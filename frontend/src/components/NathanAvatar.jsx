import { useEffect, useEffectEvent, useRef, useState } from 'react';
import riveWasm from '@rive-app/canvas-lite/rive.wasm?url';
import riveFallbackWasm from '@rive-app/canvas-lite/rive_fallback.wasm?url';
import portrait from '../../rive-avatar/nathan.svg?url';
import { createNathanMotion, NATHAN_CONTROLS } from './nathanMotion';

export function NathanAvatar({ sampleSpeech, onRenderFailure }) {
  const canvasRef = useRef(null);
  const [ready, setReady] = useState(false);

  const sample = useEffectEvent((motion, dt, displayTime, reducedMotion) => motion.step(dt, {
    mouth: sampleSpeech?.(displayTime),
    reducedMotion,
  }));

  const reportFailure = useEffectEvent(() => onRenderFailure?.());

  useEffect(() => {
    let active = true;
    let visibleInViewport = true;
    let lastFrame;
    let rive;
    let properties;
    let resizeObserver;
    let painted = false;
    let failureReported = false;
    const fail = () => {
      if (!active || painted || failureReported) return;
      failureReported = true;
      reportFailure();
    };
    const paintTimeout = setTimeout(fail, 8000);
    let probeFrame;
    let lastProbe = -Infinity;
    const canvas = canvasRef.current;
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = probeCanvas.height = 16;
    const probe = probeCanvas.getContext('2d', { willReadFrequently: true });
    const motion = createNathanMotion();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    function checkPaintedFrame() {
      probeFrame = undefined;
      if (!active || painted || !probe || !canvas.width || !canvas.height) return;

      // onAdvance can fire during a blank startup frame. Keep the poster until
      // the canvas paints visible content, including any Rive branding frame.
      probe.clearRect(0, 0, probeCanvas.width, probeCanvas.height);
      probe.drawImage(canvas, 0, 0, probeCanvas.width, probeCanvas.height);
      const pixels = probe.getImageData(0, 0, probeCanvas.width, probeCanvas.height).data;
      for (let index = 0; index < pixels.length; index += 4) {
        const visible = pixels[index + 3] > 16 && pixels[index] + pixels[index + 1] + pixels[index + 2] > 12;
        if (visible) {
          painted = true;
          clearTimeout(paintTimeout);
          setReady(true);
          return;
        }
      }
    }

    function syncVisibility() {
      if (!rive || !properties) return;
      lastFrame = undefined;
      if (visibleInViewport && !document.hidden) rive.startRendering();
      else rive.stopRendering();
    }

    const intersectionObserver = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(([entry]) => {
        visibleInViewport = entry.isIntersecting;
        syncVisibility();
      }) : null;
    intersectionObserver?.observe(canvas);
    document.addEventListener('visibilitychange', syncVisibility);

    async function loadAvatar() {
      const { Fit, Layout, Rive, RuntimeLoader } = await import('@rive-app/canvas-lite');
      if (!active) return;
      RuntimeLoader.setWasmUrl(riveWasm);
      RuntimeLoader.setWasmFallbackUrl(riveFallbackWasm);

      rive = new Rive({
        canvas,
        src: `${import.meta.env.BASE_URL}nathan.riv`,
        artboard: 'Nathan',
        stateMachine: 'Face',
        layout: new Layout({ fit: Fit.Cover }),
        autoBind: true,
        autoplay: true,
        automaticallyHandleEvents: false,
        onLoadError: fail,
        onLoad: () => {
          if (!active) return;
          const model = rive.viewModelInstance;
          const found = Object.fromEntries(Object.keys(NATHAN_CONTROLS).map(key => [key, model?.number(key)]));
          if (!found.mouthOpen || !found.mouthWidth || !found.eyeOpen) { fail(); return; }
          properties = found;
          const resize = () => rive.resizeDrawingSurfaceToCanvas(Math.min(window.devicePixelRatio || 1, 2));
          resize();
          if (typeof ResizeObserver === 'function') {
            resizeObserver = new ResizeObserver(resize);
            resizeObserver.observe(canvas);
          }
          window.addEventListener('resize', resize);
          removeResizeListener = () => window.removeEventListener('resize', resize);
          syncVisibility();
        },
        onAdvance: () => {
          if (!active || !properties) return;
          const now = performance.now();
          const frameMs = lastFrame === undefined ? 1000 / 60 : now - lastFrame;
          // This callback runs after Rive advances its bindings. The values
          // written here are applied on the following frame.
          const displayTime = now + Math.max(8, Math.min(frameMs, 34));
          const pose = sample(motion, frameMs / 1000, displayTime, reducedMotion.matches);
          lastFrame = now;
          for (const key in pose) {
            const property = properties[key];
            if (property && Math.abs(property.value - pose[key]) > 0.0005) property.value = pose[key];
          }
          if (!painted && probe && probeFrame === undefined && now - lastProbe >= 50) {
            lastProbe = now;
            probeFrame = requestAnimationFrame(checkPaintedFrame);
          }
        },
      });
    }

    let removeResizeListener;
    loadAvatar().catch(fail);
    return () => {
      active = false;
      clearTimeout(paintTimeout);
      if (probeFrame !== undefined) cancelAnimationFrame(probeFrame);
      intersectionObserver?.disconnect();
      resizeObserver?.disconnect();
      removeResizeListener?.();
      document.removeEventListener('visibilitychange', syncVisibility);
      rive?.cleanup();
    };
  }, []);

  return (
    <div className="avatar-frame">
      {!ready && <img className="avatar-frame__placeholder" src={portrait} alt="" />}
      <canvas ref={canvasRef} className="avatar-frame__canvas" data-ready={ready} />
    </div>
  );
}
