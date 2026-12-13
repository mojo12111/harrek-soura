import { FaceDetector, FilesetResolver } from "./vendor/face/vision_bundle.mjs";

const assets = new URL("./vendor/face/", import.meta.url);
let detectorPromise;

async function createDetector() {
  const files = await FilesetResolver.forVisionTasks(new URL("wasm", assets).href);
  return FaceDetector.createFromOptions(files, {
    baseOptions: { modelAssetPath: new URL("blaze_face_short_range.tflite", assets).href, delegate: "CPU" },
    runningMode: "IMAGE",
    minDetectionConfidence: 0.52,
  });
}

export async function detectFaces(photo) {
  detectorPromise ??= createDetector().catch((error) => {
    detectorPromise = undefined;
    throw error;
  });
  const detector = await detectorPromise;
  const { width, height } = photo;

  return detector.detect(photo).detections
    .map((detection) => detection.boundingBox)
    .filter((box) => box && box.width > 0 && box.height > 0)
    .sort((first, second) => second.width * second.height - first.width * first.height)
    .map((box) => ({
      left: box.originX / width,
      right: (box.originX + box.width) / width,
      top: box.originY / height,
      bottom: (box.originY + box.height) / height,
    }));
}
