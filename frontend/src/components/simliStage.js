export function readSimliStage(video) {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || !videoHeight) return undefined;
  const style = {};

  // Extend the studio tones from the outside of the video, away from the face and shoulders.
  const width = 24;
  const height = 24;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return style;

  try {
    context.drawImage(video, 0, 0, width, height);
    const pixelData = context.getImageData(0, 0, width, height).data;
    const stops = [2, 10, 17];
    const backdrop = (side, x) => {
      const colors = stops.map(y => {
        const start = (y * width + x) * 4;
        return `rgb(${pixelData[start]}, ${pixelData[start + 1]}, ${pixelData[start + 2]}) ${Math.round(y / (height - 1) * 100)}%`;
      });
      return `linear-gradient(${colors.join(', ')}) ${side} / 50% 100% no-repeat`;
    };
    style['--simli-backdrop'] = `${backdrop('left', 1)}, ${backdrop('right', width - 2)}`;
    const backdropColors = stops.map(y => {
      const left = (y * width + 1) * 4;
      const right = (y * width + width - 2) * 4;
      const rgb = [0, 1, 2].map(channel => Math.round((pixelData[left + channel] + pixelData[right + channel]) / 2));
      return `rgb(${rgb.join(' ')})`;
    });
    style['--simli-portrait-backdrop'] = `linear-gradient(${backdropColors.join(', ')})`;
  } catch {
    // The video can still play if the browser prevents reading its pixels.
  }
  return style;
}
