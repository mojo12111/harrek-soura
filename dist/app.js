    "use strict";

    const FPS = 30;
    const SECONDS = 7;
    const FRAME_COUNT = FPS * SECONDS;
    const MOTION_SECONDS = 6.5;
    const ZOOM = 1.55;
    const MAX_SIDE = 1920;
    const MAX_PIXELS = 1920 * 1080;

    const photoInput = document.getElementById("photo");
    const chooseButton = document.getElementById("choose");
    const uploadText = document.getElementById("upload-text");
    const filename = document.getElementById("filename");
    const motion = document.getElementById("motion");
    const exportButton = document.getElementById("export");
    const progressBar = document.getElementById("progress");
    const status = document.getElementById("status");
    const stage = document.getElementById("stage");
    const empty = document.getElementById("empty");
    const preview = document.getElementById("preview");
    const previewContext = preview.getContext("2d", { alpha: false });
    const playButton = document.getElementById("play");
    const seek = document.getElementById("seek");
    const time = document.getElementById("time");
    const focusInfo = document.getElementById("focus-info");
    const focusPanel = document.getElementById("focus-panel");
    const focusResetButton = document.getElementById("focus-reset");
    const focusMarker = document.getElementById("focus-marker");

    const CENTER = { x: 0.5, y: 0.5 };
    const FOCUS_MESSAGES = {
      searching: "كنقلبو على الوجه… تقدر تختار التركيز بالنقر على الصورة.",
      found: "التركيز على الوجه تلقائياً. نقر على الصورة باش تبدّلو.",
      empty: "ما لقيناش وجه. نقر على الصورة باش تحدّد فين يركّز الزوم.",
      unavailable: "التعرّف التلقائي ما خدمش. حدّد التركيز بالنقر على الصورة.",
      manual: "التركيز على النقطة اللي اخترتي فالصورة.",
    };

    let photo;
    let sourceName;
    let direction = motion.querySelector("input:checked").value;
    let loading = false;
    let exporting = false;
    let download;
    let previewTime = 0;
    let playbackRequest = 0;
    let detectionStatus = "searching";
    let detectedFaces = [];
    let manualPoint;

    function setStatus(message = "", error = false) {
      status.textContent = message;
      status.dataset.error = String(error);
    }

    function syncControls() {
      chooseButton.disabled = exporting || loading;
      motion.disabled = exporting;
      exportButton.disabled = !photo || exporting || loading || (detectionStatus === "searching" && !manualPoint);
      exportButton.textContent = exporting ? "كنوجدو الفيديو…" : "حمّل الفيديو MP4";
      exportButton.setAttribute("aria-busy", String(exporting));
      preview.setAttribute("aria-disabled", String(exporting || loading));
      focusResetButton.disabled = exporting || loading;
    }

    function clearDownload() {
      if (!download) return;
      URL.revokeObjectURL(download.url);
      download = undefined;
    }

    function videoSize(width, height) {
      const scale = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
      const even = (value) => Math.max(16, Math.floor(value / 2) * 2);
      return { width: even(width * scale), height: even(height * scale) };
    }

    async function readPhoto(file) {
      const url = URL.createObjectURL(file);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const { naturalWidth, naturalHeight } = image;
        if (!naturalWidth || !naturalHeight) throw new Error("Empty image");

        const still = document.createElement("canvas");
        const size = videoSize(naturalWidth, naturalHeight);
        still.width = size.width;
        still.height = size.height;
        const context = still.getContext("2d", { alpha: false });
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, still.width, still.height);
        context.imageSmoothingQuality = "high";

        const scale = Math.max(still.width / naturalWidth, still.height / naturalHeight);
        const width = naturalWidth * scale;
        const height = naturalHeight * scale;
        context.drawImage(image, (still.width - width) / 2, (still.height - height) / 2, width, height);
        return still;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    async function loadPhoto(file) {
      if (!file || exporting || loading) return;
      loading = true;
      setStatus();
      syncControls();
      try {
        const nextPhoto = await readPhoto(file);
        pausePreview();
        clearDownload();
        photo = nextPhoto;
        detectionStatus = "searching";
        detectedFaces = [];
        manualPoint = undefined;
        sourceName = file.name.replace(/\.[^.]+$/, "") || "photo";
        uploadText.textContent = "بدّل الصورة";
        filename.textContent = file.name;
        filename.title = file.name;
        preview.width = photo.width;
        preview.height = photo.height;
        empty.hidden = true;
        preview.hidden = false;
        focusPanel.hidden = false;
        playButton.disabled = false;
        seek.disabled = false;
        fitPreview();
        showFrame(0);
        refreshFocus();
        void findFaces(nextPhoto);
      } catch (error) {
        console.warn("Could not open this photo", error);
        setStatus("ما قدرناش نقراو هاد الصورة. جرّب JPG أو PNG أو WebP.", true);
      } finally {
        loading = false;
        syncControls();
      }
    }

    function fitPreview() {
      if (!photo) return;
      const scale = Math.min((stage.clientWidth - 30) / photo.width, (stage.clientHeight - 30) / photo.height);
      preview.style.setProperty("--frame-width", photo.width * scale + "px");
      preview.style.setProperty("--frame-height", photo.height * scale + "px");
      updateFocusMarker();
    }

    const clamp = (value, max = 1) => Math.min(max, Math.max(0, value));
    const motionPosition = (seconds) => Math.min(1, seconds / MOTION_SECONDS);

    function facePoint(face) {
      return { x: clamp((face.left + face.right) / 2), y: clamp((face.top + face.bottom) / 2) };
    }

    function focusPoint() {
      if (manualPoint) return manualPoint;
      return detectedFaces.length ? facePoint(detectedFaces[0]) : CENTER;
    }

    function frameTransform(still, position, mode, target) {
      const progress = mode === "in-out" ? 1 - Math.abs(2 * position - 1) : position;
      const eased = progress * progress * (3 - 2 * progress);
      const amount = mode === "out" ? 1 - eased : eased;
      const zoom = 1 + (ZOOM - 1) * amount;
      const maxX = still.width * (ZOOM - 1);
      const maxY = still.height * (ZOOM - 1);
      return {
        x: clamp(still.width * (target.x * ZOOM - 0.5), maxX) * amount,
        y: clamp(still.height * (target.y * ZOOM - 0.5), maxY) * amount,
        width: still.width * zoom,
        height: still.height * zoom,
      };
    }

    function drawFrame(context, still, position, mode, target) {
      const { x, y, width, height } = frameTransform(still, position, mode, target);
      context.imageSmoothingQuality = "high";
      context.drawImage(still, -x, -y, width, height);
    }

    function updateFocusMarker() {
      focusMarker.hidden = !photo || Boolean(playbackRequest) || (!manualPoint && !detectedFaces.length);
      if (focusMarker.hidden) return;

      const point = focusPoint();
      const frame = frameTransform(photo, motionPosition(previewTime), direction, point);
      const photoRect = preview.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const x = (point.x * frame.width - frame.x) * photoRect.width / photo.width;
      const y = (point.y * frame.height - frame.y) * photoRect.height / photo.height;
      focusMarker.style.left = (photoRect.left - stageRect.left + x) + "px";
      focusMarker.style.top = (photoRect.top - stageRect.top + y) + "px";
    }

    function refreshFocus() {
      const message = FOCUS_MESSAGES[manualPoint ? "manual" : detectionStatus];
      if (focusInfo.textContent !== message) focusInfo.textContent = message;
      focusResetButton.hidden = !manualPoint;
      focusResetButton.textContent = detectedFaces.length || detectionStatus === "searching" ?
        "رجّع التركيز التلقائي" : "رجّع للوسط";
      showFrame(previewTime);
      syncControls();
    }

    async function findFaces(still) {
      let faces = [];
      let result;
      try {
        const { detectFaces } = await import("./face.js");
        faces = await detectFaces(still);
        result = faces.length ? "found" : "empty";
      } catch (error) {
        console.warn("Face detection unavailable", error);
        result = "unavailable";
      }

      if (photo !== still) return;
      detectedFaces = faces;
      detectionStatus = result;
      refreshFocus();
    }

    function setFocus(point) {
      pausePreview();
      clearDownload();
      setStatus();
      manualPoint = point;
      refreshFocus();
    }

    function chooseFocus(event) {
      if (!photo || loading || exporting) return;
      const bounds = preview.getBoundingClientRect();
      const frame = frameTransform(photo, motionPosition(previewTime), direction, focusPoint());
      const point = {
        x: clamp(((event.clientX - bounds.left) * photo.width / bounds.width + frame.x) / frame.width),
        y: clamp(((event.clientY - bounds.top) * photo.height / bounds.height + frame.y) / frame.height),
      };
      const face = detectedFaces.find((box) => point.x >= box.left && point.x <= box.right &&
        point.y >= box.top && point.y <= box.bottom);
      setFocus(face ? facePoint(face) : point);
    }

    function moveFocus(event) {
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!delta || !photo || loading || exporting) return;
      event.preventDefault();
      const point = focusPoint();
      setFocus({ x: clamp(point.x + delta[0] * 0.02), y: clamp(point.y + delta[1] * 0.02) });
    }

    function showFrame(seconds) {
      previewTime = seconds;
      seek.value = String(seconds);
      time.textContent = "0:" + String(Math.floor(seconds)).padStart(2, "0") + " / 0:07";
      if (photo) {
        drawFrame(previewContext, photo, motionPosition(previewTime), direction, focusPoint());
        updateFocusMarker();
      }
    }

    function pausePreview() {
      cancelAnimationFrame(playbackRequest);
      playbackRequest = 0;
      playButton.dataset.playing = "false";
      playButton.setAttribute("aria-label", "شغّل المعاينة");
      updateFocusMarker();
    }

    function togglePreview() {
      if (playbackRequest) {
        pausePreview();
        return;
      }
      if (previewTime >= SECONDS) showFrame(0);

      const start = performance.now() - previewTime * 1000;
      playButton.dataset.playing = "true";
      playButton.setAttribute("aria-label", "وقّف المعاينة");
      function tick(now) {
        showFrame(Math.min(SECONDS, (now - start) / 1000));
        if (previewTime >= SECONDS) pausePreview();
        else playbackRequest = requestAnimationFrame(tick);
      }
      playbackRequest = requestAnimationFrame(tick);
      updateFocusMarker();
    }

    async function getEncoderConfig(width, height) {
      if (!window.VideoEncoder || !window.VideoFrame) return null;

      const base = {
        width, height, framerate: FPS,
        bitrate: Math.round(Math.max(1_500_000, width * height * 3.2)),
        latencyMode: "realtime",
        avc: { format: "avc" },
      };
      for (const hardwareAcceleration of ["prefer-software", "no-preference"]) {
        const config = { ...base, hardwareAcceleration, codec: "avc1.42002a" };
        const result = await VideoEncoder.isConfigSupported(config);
        if (result.supported) return config;
      }
      return null;
    }

    const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

    async function makeVideo(still, mode, focus, config) {
      const { width, height } = still;
      const target = new Mp4Muxer.ArrayBufferTarget();
      const muxer = new Mp4Muxer.Muxer({
        target,
        video: { codec: "avc", width, height, frameRate: FPS },
        fastStart: "in-memory",
      });

      let framesWritten = 0;
      let encodeError;
      const encoder = new VideoEncoder({
        output(chunk, metadata) {
          try {
            muxer.addVideoChunk(chunk, metadata);
            progressBar.value = ++framesWritten / FRAME_COUNT;
          } catch (error) {
            encodeError = error;
          }
        },
        error(error) { encodeError = error; },
      });
      const render = document.createElement("canvas");
      render.width = width;
      render.height = height;
      const context = render.getContext("2d", { alpha: false });

      try {
        encoder.configure(config);
        for (let index = 0; index < FRAME_COUNT; index++) {
          while (!encodeError && encoder.encodeQueueSize >= 6) await nextTurn();
          if (encodeError) throw encodeError;
          drawFrame(context, still, motionPosition(index / FPS), mode, focus);
          const timestamp = Math.round(index * 1_000_000 / FPS);
          const end = Math.round((index + 1) * 1_000_000 / FPS);
          const frame = new VideoFrame(render, { timestamp, duration: end - timestamp });
          try {
            encoder.encode(frame, { keyFrame: index % FPS === 0 });
          } finally {
            frame.close();
          }
          if (index % 6 === 0) await nextTurn();
        }
        await encoder.flush();
        if (encodeError) throw encodeError;
        if (framesWritten !== FRAME_COUNT) throw new Error("Export did not contain every frame");
        muxer.finalize();
        return new Blob([target.buffer], { type: "video/mp4" });
      } finally {
        if (encoder.state !== "closed") encoder.close();
      }
    }

    function saveDownload() {
      const link = document.createElement("a");
      link.href = download.url;
      link.download = download.name;
      document.body.append(link);
      link.click();
      link.remove();
    }

    async function exportVideo() {
      if (exportButton.disabled) return;
      if (download) {
        saveDownload();
        return;
      }
      pausePreview();
      exporting = true;
      syncControls();
      setStatus("كنوجدو الفيديو ديال 7 ثواني…");
      progressBar.value = 0;
      progressBar.hidden = false;
      try {
        const config = await getEncoderConfig(photo.width, photo.height);
        if (!config) {
          setStatus("باش تحمّل MP4، حلّ هاد الصفحة فـ Chrome أو Edge.", true);
          return;
        }
        const blob = await makeVideo(photo, direction, focusPoint(), config);
        download = {
          url: URL.createObjectURL(blob),
          name: sourceName + "-zoom-" + direction + ".mp4",
        };
        saveDownload();
        setStatus("الفيديو واجد.");
      } catch (error) {
        console.error("MP4 export failed", error);
        setStatus("ما تسجّلش الفيديو. عاود جرّب التحميل.", true);
      } finally {
        progressBar.hidden = true;
        exporting = false;
        syncControls();
      }
    }

    chooseButton.addEventListener("click", () => photoInput.click());
    photoInput.addEventListener("change", () => {
      const file = photoInput.files[0];
      photoInput.value = "";
      void loadPhoto(file);
    });
    chooseButton.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (!chooseButton.disabled) chooseButton.classList.add("dragging");
    });
    chooseButton.addEventListener("dragleave", () => chooseButton.classList.remove("dragging"));
    chooseButton.addEventListener("drop", (event) => {
      event.preventDefault();
      chooseButton.classList.remove("dragging");
      void loadPhoto(event.dataTransfer.files[0]);
    });
    motion.addEventListener("change", (event) => {
      direction = event.target.value;
      pausePreview();
      clearDownload();
      setStatus();
      showFrame(0);
    });
    playButton.addEventListener("click", togglePreview);
    preview.addEventListener("click", chooseFocus);
    preview.addEventListener("keydown", moveFocus);
    focusResetButton.addEventListener("click", () => setFocus(undefined));
    seek.addEventListener("input", () => {
      pausePreview();
      showFrame(Number(seek.value));
    });
    exportButton.addEventListener("click", () => void exportVideo());
    new ResizeObserver(fitPreview).observe(stage);
