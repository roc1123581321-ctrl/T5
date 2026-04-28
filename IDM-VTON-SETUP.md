# IDM-VTON Local Setup Notes

這個 DEMO 已經改成以 `DEMO/idm-vton` 內的 `omo_run_tryon.py` 作為本地換衣入口，
由 `worker/src/worker.js` 用 `conda run -n idm python ...` 呼叫。

## 目前程式預設

- API: `http://localhost:3100`
- UI: `http://localhost:8180`
- Worker Python wrapper: `DEMO/idm-vton/omo_run_tryon.py`
- Conda env name: `idm`
- Model source: `yisol/IDM-VTON`

## 需要先準備的環境

在 `DEMO/idm-vton` 下執行：

```powershell
conda env create -f environment.yaml
conda activate idm
```

## 額外需要補的檔案 / 依賴

官方 README 提到以下 checkpoint 需要存在於 `ckpt/` 下：

```text
ckpt/
  densepose/model_final_162be9.pkl
  humanparsing/parsing_atr.onnx
  humanparsing/parsing_lip.onnx
  openpose/ckpts/body_pose_model.pth
```

另外，`omo_run_tryon.py` 會使用：

- torch
- torchvision
- diffusers
- transformers
- onnxruntime
- detectron2

其中 **detectron2 在 Windows 上通常最麻煩**，若本機直接安裝失敗，優先考慮：

1. 用支援 CUDA 的 WSL / Linux 環境跑 IDM-VTON
2. 或另外準備可用的 Python/Conda GPU 主機環境

## Worker 目前如何呼叫

Node worker 會傳這些參數給 wrapper：

```text
--person-image <使用者自拍暫存圖>
--garment-image <2.BEDEMO 商品圖路徑>
--garment-description <由商品檔名推導>
--output-image <api/generated 輸出圖>
--model-source yisol/IDM-VTON
```

## 目前已完成

- 已將 FaceFusion worker 改成 IDM-VTON wrapper 呼叫路徑
- 已將 API 改成 `selfie + garment` 契約
- 已將本地預設 port 改成 `3100 / 8180`
- 已將 `ui/index.html` 改成以「自拍 + 商品圖 + 試穿結果」為主流程

## 目前尚未完成

- 本機 `idm` conda 環境與 detectron2 / checkpoint 尚未完成安裝驗證
- 尚未做真實 end-to-end try-on 執行驗證
