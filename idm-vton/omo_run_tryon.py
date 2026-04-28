import argparse
import sys
from pathlib import Path
from typing import List

import numpy as np
import torch
from PIL import Image
from detectron2.data.detection_utils import convert_PIL_to_numpy, _apply_exif_orientation
from diffusers import AutoencoderKL, DDPMScheduler
from torchvision import transforms
from torchvision.transforms.functional import to_pil_image
from transformers import (
    AutoTokenizer,
    CLIPImageProcessor,
    CLIPTextModel,
    CLIPTextModelWithProjection,
    CLIPVisionModelWithProjection,
)

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "gradio_demo"))

import apply_net  # noqa: E402
from gradio_demo.utils_mask import get_mask_location  # noqa: E402
from preprocess.humanparsing.run_parsing import Parsing  # noqa: E402
from preprocess.openpose.run_openpose import OpenPose  # noqa: E402
from src.tryon_pipeline import StableDiffusionXLInpaintPipeline as TryonPipeline  # noqa: E402
from src.unet_hacked_garmnet import UNet2DConditionModel as UNet2DConditionModelRef  # noqa: E402
from src.unet_hacked_tryon import UNet2DConditionModel  # noqa: E402


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run single-image IDM-VTON try-on")
    parser.add_argument("--person-image", required=True)
    parser.add_argument("--garment-image", required=True)
    parser.add_argument("--garment-description", default="upper body garment")
    parser.add_argument("--output-image", required=True)
    parser.add_argument("--model-source", default="yisol/IDM-VTON")
    parser.add_argument("--denoise-steps", type=int, default=30)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--category", default="upper_body")
    return parser.parse_args()


def load_pipeline(model_source: str):
    unet = UNet2DConditionModel.from_pretrained(model_source, subfolder="unet", torch_dtype=torch.float16)
    tokenizer_one = AutoTokenizer.from_pretrained(model_source, subfolder="tokenizer", use_fast=False)
    tokenizer_two = AutoTokenizer.from_pretrained(model_source, subfolder="tokenizer_2", use_fast=False)
    noise_scheduler = DDPMScheduler.from_pretrained(model_source, subfolder="scheduler")
    text_encoder_one = CLIPTextModel.from_pretrained(model_source, subfolder="text_encoder", torch_dtype=torch.float16)
    text_encoder_two = CLIPTextModelWithProjection.from_pretrained(model_source, subfolder="text_encoder_2", torch_dtype=torch.float16)
    image_encoder = CLIPVisionModelWithProjection.from_pretrained(model_source, subfolder="image_encoder", torch_dtype=torch.float16)
    vae = AutoencoderKL.from_pretrained(model_source, subfolder="vae", torch_dtype=torch.float16)
    unet_encoder = UNet2DConditionModelRef.from_pretrained(model_source, subfolder="unet_encoder", torch_dtype=torch.float16)

    for model in [unet, text_encoder_one, text_encoder_two, image_encoder, vae, unet_encoder]:
        model.requires_grad_(False)

    pipe = TryonPipeline.from_pretrained(
        model_source,
        unet=unet,
        vae=vae,
        feature_extractor=CLIPImageProcessor(),
        text_encoder=text_encoder_one,
        text_encoder_2=text_encoder_two,
        tokenizer=tokenizer_one,
        tokenizer_2=tokenizer_two,
        scheduler=noise_scheduler,
        image_encoder=image_encoder,
        torch_dtype=torch.float16,
    )
    pipe.unet_encoder = unet_encoder
    return pipe


def main() -> int:
    args = parse_args()
    if not torch.cuda.is_available():
        raise RuntimeError("IDM-VTON 目前需要可用的 CUDA GPU 環境。")

    device = "cuda:0"
    tensor_transform = transforms.Compose([
        transforms.ToTensor(),
        transforms.Normalize([0.5], [0.5]),
    ])

    pipe = load_pipeline(args.model_source)
    pipe.to(device)
    pipe.unet_encoder.to(device)

    parsing_model = Parsing(0)
    openpose_model = OpenPose(0)
    openpose_model.preprocessor.body_estimation.model.to(device)

    person_image = Image.open(args.person_image).convert("RGB").resize((768, 1024))
    garment_image = Image.open(args.garment_image).convert("RGB").resize((768, 1024))

    keypoints = openpose_model(person_image.resize((384, 512)))
    model_parse, _ = parsing_model(person_image.resize((384, 512)))
    mask, _ = get_mask_location("hd", args.category, model_parse, keypoints)
    mask = mask.resize((768, 1024))
    mask_gray = (1 - transforms.ToTensor()(mask)) * tensor_transform(person_image)
    _ = to_pil_image((mask_gray + 1.0) / 2.0)

    human_img_arg = _apply_exif_orientation(person_image.resize((384, 512)))
    human_img_arg = convert_PIL_to_numpy(human_img_arg, format="BGR")
    densepose_args = apply_net.create_argument_parser().parse_args((
        "show",
        "./configs/densepose_rcnn_R_50_FPN_s1x.yaml",
        "./ckpt/densepose/model_final_162be9.pkl",
        "dp_segm",
        "-v",
        "--opts",
        "MODEL.DEVICE",
        "cuda",
    ))
    pose_img = densepose_args.func(densepose_args, human_img_arg)
    pose_img = Image.fromarray(pose_img[:, :, ::-1]).resize((768, 1024))

    with torch.no_grad():
        with torch.cuda.amp.autocast():
            prompt = "model is wearing " + args.garment_description
            negative_prompt = "monochrome, lowres, bad anatomy, worst quality, low quality"
            prompt_embeds, negative_prompt_embeds, pooled_prompt_embeds, negative_pooled_prompt_embeds = pipe.encode_prompt(
                prompt,
                num_images_per_prompt=1,
                do_classifier_free_guidance=True,
                negative_prompt=negative_prompt,
            )

            cloth_prompt = "a photo of " + args.garment_description
            if not isinstance(cloth_prompt, List):
                cloth_prompt = [cloth_prompt]
            if not isinstance(negative_prompt, List):
                negative_prompt = [negative_prompt]

            prompt_embeds_cloth, _, _, _ = pipe.encode_prompt(
                cloth_prompt,
                num_images_per_prompt=1,
                do_classifier_free_guidance=False,
                negative_prompt=negative_prompt,
            )

            pose_tensor = tensor_transform(pose_img).unsqueeze(0).to(device, torch.float16)
            garment_tensor = tensor_transform(garment_image).unsqueeze(0).to(device, torch.float16)
            generator = torch.Generator(device).manual_seed(args.seed)
            images = pipe(
                prompt_embeds=prompt_embeds.to(device, torch.float16),
                negative_prompt_embeds=negative_prompt_embeds.to(device, torch.float16),
                pooled_prompt_embeds=pooled_prompt_embeds.to(device, torch.float16),
                negative_pooled_prompt_embeds=negative_pooled_prompt_embeds.to(device, torch.float16),
                num_inference_steps=args.denoise_steps,
                generator=generator,
                strength=1.0,
                pose_img=pose_tensor,
                text_embeds_cloth=prompt_embeds_cloth.to(device, torch.float16),
                cloth=garment_tensor,
                mask_image=mask,
                image=person_image,
                height=1024,
                width=768,
                ip_adapter_image=garment_image.resize((768, 1024)),
                guidance_scale=2.0,
            )[0]

    output_image = images[0] if isinstance(images, list) else images
    output_path = Path(args.output_image)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_image.save(output_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
