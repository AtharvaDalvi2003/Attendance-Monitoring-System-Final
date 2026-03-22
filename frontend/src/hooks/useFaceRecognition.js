import { useState, useRef, useCallback, useEffect } from 'react';
import * as faceapi from 'face-api.js';

const MODEL_URL       = '/models';
const MATCH_THRESHOLD = 0.6;

// Very lenient detector — works in low light, small faces, any position
const OPTS = () => new faceapi.TinyFaceDetectorOptions({
  inputSize: 224,
  scoreThreshold: 0.1,   // accept very low confidence detections
});

export const useFaceRecognition = () => {
  const [modelsLoaded,    setModelsLoaded]    = useState(false);
  const [modelError,      setModelError]      = useState(null);
  const [isDetecting,     setIsDetecting]     = useState(false);
  const [detectionResult, setDetectionResult] = useState(null);
  const [faceGuidance,    setFaceGuidance]    = useState(null);

  const videoRef    = useRef(null);
  const canvasRef   = useRef(null);
  const streamRef   = useRef(null);
  const intervalRef = useRef(null);

  // ── Load models ───────────────────────────────────────────────────────────────
  const loadModels = useCallback(async () => {
    try {
      setModelError(null);
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);
      setModelsLoaded(true);
      console.log('✅ Models loaded');
    } catch (err) {
      console.error('Model load error:', err);
      setModelError('Failed to load face recognition models. Make sure /public/models folder has the model files.');
    }
  }, []);

  useEffect(() => { if (!modelsLoaded) loadModels(); }, [loadModels, modelsLoaded]);
  useEffect(() => () => stopCamera(), []); // eslint-disable-line

  // ── Start camera ──────────────────────────────────────────────────────────────
  const startCamera = useCallback(async () => {
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }

      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await new Promise((resolve) => {
          video.onloadedmetadata = () => video.play().then(resolve).catch(resolve);
          setTimeout(resolve, 3000); // safety fallback
        });
        // Let camera auto-exposure stabilise
        await new Promise((r) => setTimeout(r, 1500));
      }
      return true;
    } catch (err) {
      const msg =
        err.name === 'NotAllowedError' ? 'Camera permission denied. Click the camera icon in your browser address bar and allow access.' :
        err.name === 'NotFoundError'   ? 'No camera detected. Please connect a webcam.' :
        `Camera error: ${err.message}`;
      throw new Error(msg);
    }
  }, []);

  // ── Stop camera ───────────────────────────────────────────────────────────────
  const stopCamera = useCallback(() => {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    if (streamRef.current) { streamRef.current.getTracks().forEach((t) => t.stop()); streamRef.current = null; }
    if (videoRef.current) videoRef.current.srcObject = null;
    setIsDetecting(false);
    setFaceGuidance(null);
  }, []);

  // ── Wait for video to have real dimensions ─────────────────────────────────────
  const waitForVideo = async () => {
    const video = videoRef.current;
    if (!video) return false;
    let tries = 0;
    while (tries < 20) {
      if (video.videoWidth > 0 && video.videoHeight > 0 && video.readyState >= 2) return true;
      await new Promise((r) => setTimeout(r, 300));
      tries++;
    }
    return false;
  };

  // ── Core: detect ONE face and return its descriptor ────────────────────────────
  // This is the SIMPLE version — no alignment checks, no lighting checks.
  // It just tries to find a face and return the descriptor.
  const detectOnce = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !modelsLoaded) return null;

    try {
      const result = await faceapi
        .detectSingleFace(video, OPTS())
        .withFaceLandmarks()
        .withFaceDescriptor();

      if (result && result.descriptor) {
        setFaceGuidance({ status: 'ok', message: '✅ Face detected!' });
        return Array.from(result.descriptor);
      } else {
        setFaceGuidance({ status: 'error', message: '👤 No face detected — look directly at camera' });
        return null;
      }
    } catch (err) {
      console.warn('detectOnce error:', err);
      return null;
    }
  }, [modelsLoaded]);

  // ── captureDescriptor: keep trying until a face is found ──────────────────────
  const captureDescriptor = useCallback(async (timeoutMs = 10000) => {
    const video = videoRef.current;
    if (!video || !modelsLoaded) return null;

    // First make sure video is playing
    const ready = await waitForVideo();
    if (!ready) {
      console.warn('Video not ready');
      return null;
    }

    const deadline = Date.now() + timeoutMs;
    let attempts = 0;

    while (Date.now() < deadline) {
      attempts++;
      const descriptor = await detectOnce();
      if (descriptor && descriptor.length === 128) {
        console.log(`✅ Face captured on attempt ${attempts}`);
        return descriptor;
      }
      // Wait before retrying
      await new Promise((r) => setTimeout(r, 600));
    }

    console.warn(`Face not captured after ${attempts} attempts`);
    return null;
  }, [modelsLoaded, detectOnce]);

  // ── captureMultipleSamples: take N samples and average them ───────────────────
  // Used for enrollment — averages multiple captures for a stable descriptor
  const captureMultipleSamples = useCallback(async (count = 5, onProgress) => {
    const descriptors = [];

    // Give camera extra time to stabilise before starting
    await new Promise((r) => setTimeout(r, 500));

    for (let i = 0; i < count; i++) {
      setFaceGuidance({ status: 'warning', message: `📸 Capturing sample ${i + 1} of ${count}...` });

      // Try for up to 8 seconds per sample
      const d = await captureDescriptor(8000);

      if (d && d.length === 128) {
        descriptors.push(d);
        onProgress && onProgress(descriptors.length, count);
        console.log(`Sample ${descriptors.length}/${count} captured`);
      } else {
        console.warn(`Sample ${i + 1} failed — continuing`);
      }

      // Short pause between samples
      await new Promise((r) => setTimeout(r, 400));
    }

    console.log(`Captured ${descriptors.length}/${count} samples`);

    // Need at least 1 good sample to proceed
    if (descriptors.length === 0) return null;

    // Average all captured descriptors
    const avg = Array.from({ length: 128 }, (_, idx) =>
      descriptors.reduce((sum, d) => sum + d[idx], 0) / descriptors.length
    );
    return avg;
  }, [captureDescriptor]);

  // ── Continuous recognition loop for attendance ────────────────────────────────
  const startRecognition = useCallback(async (storedDescriptors, onMatch) => {
    if (!modelsLoaded || !videoRef.current) return;

    setIsDetecting(true);
    setDetectionResult(null);

    const labeled = storedDescriptors.map((s) =>
      new faceapi.LabeledFaceDescriptors(s.studentId, [new Float32Array(s.descriptor)])
    );

    if (!labeled.length) {
      setDetectionResult({ error: 'No registered faces found.' });
      setIsDetecting(false);
      return;
    }

    const matcher = new faceapi.FaceMatcher(labeled, MATCH_THRESHOLD);

    intervalRef.current = setInterval(async () => {
      const video = videoRef.current;
      if (!video || !video.videoWidth) return;

      try {
        const detections = await faceapi
          .detectAllFaces(video, OPTS())
          .withFaceLandmarks()
          .withFaceDescriptors();

        // Draw boxes on canvas overlay
        if (canvasRef.current && video.videoWidth) {
          const dims    = faceapi.matchDimensions(canvasRef.current, video, true);
          const resized = faceapi.resizeResults(detections, dims);
          const ctx     = canvasRef.current.getContext('2d');
          ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
          faceapi.draw.drawDetections(canvasRef.current, resized);
        }

        if (detections.length === 0) {
          setFaceGuidance({ status: 'error', message: '👤 No face detected — look at the camera' });
          return;
        }

        setFaceGuidance({ status: 'ok', message: '✅ Face detected — matching...' });

        for (const det of detections) {
          const best = matcher.findBestMatch(det.descriptor);
          if (best.label !== 'unknown') {
            const matched = storedDescriptors.find((s) => s.studentId === best.label);
            if (matched) {
              clearInterval(intervalRef.current);
              intervalRef.current = null;
              setIsDetecting(false);
              const result = {
                studentId:  matched.studentId,
                userId:     matched.userId,
                name:       matched.name,
                rollNumber: matched.rollNumber,
                confidence: 1 - best.distance,
                distance:   best.distance,
              };
              setDetectionResult(result);
              onMatch && onMatch(result);
              return;
            }
          }
        }
      } catch (err) {
        console.error('Recognition loop error:', err);
      }
    }, 700);
  }, [modelsLoaded]);

  const stopRecognition = useCallback(() => {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    setIsDetecting(false);
  }, []);

  return {
    modelsLoaded, modelError,
    isDetecting, detectionResult,
    faceGuidance,
    videoRef, canvasRef,
    loadModels, startCamera, stopCamera,
    startRecognition, stopRecognition,
    captureDescriptor, captureMultipleSamples,
    detectOnce,
    setDetectionResult,
  };
};