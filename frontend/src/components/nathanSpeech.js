import { ipaToArticulation, ipaToViseme } from '../avatarUtils';

const REST = [0, 0.65];
export const RESTING_MOUTH = { mouthOpen: REST[0], mouthWidth: REST[1] };
export const SPEECH_PREROLL_SECONDS = 0.045;

const SHAPES = {
  IDLE: REST,
  MBPV: [0, 0.59],
  AH: [0.86, 0.78],
  EH: [0.46, 0.84],
  EE: [0.27, 0.95],
  O: [0.66, 0.32],
  OO: [0.52, 0.24],
  UW: [0.37, 0.12],
  FV: [0.19, 0.94],
  SZ: [0.14, 0.85],
  SH: [0.29, 0.51],
  TH: [0.26, 0.76],
  L: [0.37, 0.70],
  TSN: [0.22, 0.67],
  UH: [0.20, 0.64],
  ER: [0.27, 0.48],
};

const VOWEL_GLIDES = {
  AI: ['AH', 'EE'],
  AW: ['AH', 'UW'],
  AY: ['EH', 'EE'],
  OY: ['O', 'EE'],
  OW: ['O', 'UW'],
};

const ARTICULATION_LEAD = 0.048;
const LIP_CLOSURE_LEAD = 0.057;
const PCM_LEAD = 0.024;
const CUE_RELEASE = 0.030;

const clamp = value => Math.max(0, Math.min(1, value));
const lerp = (from, to, weight) => from + (to - from) * weight;
function ease(progress) {
  const t = clamp(progress);
  return t * t * (3 - 2 * t);
}

function blend(from, to, weight) {
  return [lerp(from[0], to[0], weight), lerp(from[1], to[1], weight)];
}

// Convert the intended display time to the clock of the sample reaching the output.
export function audioTimeAt(context, displayTime) {
  const timestamp = context.getOutputTimestamp?.();
  if (timestamp?.performanceTime > 0 && Number.isFinite(timestamp.contextTime)) {
    return Math.max(0, timestamp.contextTime + (displayTime - timestamp.performanceTime) / 1000);
  }
  const framesAhead = (displayTime - performance.now()) / 1000;
  return Math.max(0, context.currentTime + framesAhead - (context.baseLatency ?? 0) - (context.outputLatency ?? 0));
}

export function createSpeechChunk(start, mediaStart, samples, sampleRate) {
  const window = Math.max(1, Math.round(sampleRate * 0.012));
  const levels = new Float32Array(Math.ceil(samples.length / window));
  for (let index = 0; index < levels.length; index++) {
    const center = (index + 0.5) * window;
    const first = Math.max(0, Math.floor(center - window));
    const last = Math.min(samples.length, Math.ceil(center + window));
    let energy = 0;
    let count = 0;
    for (let sample = first; sample < last; sample += 4) {
      energy += samples[sample] * samples[sample];
      count++;
    }
    levels[index] = Math.sqrt(energy / count);
  }
  return { start, end: start + samples.length / sampleRate, mediaStart, levels, step: window / sampleRate };
}

export function appendPhonemeCues(cues, timestamps, receivedAt = -Infinity) {
  if (!Array.isArray(timestamps?.phonemes) || !Array.isArray(timestamps.start)) return;
  timestamps.phonemes.forEach((phoneme, index) => {
    const start = timestamps.start[index];
    if (typeof phoneme !== 'string' || !Number.isFinite(start) || start < 0) return;
    const explicitEnd = timestamps.end?.[index];
    const nextStart = timestamps.start[index + 1];
    const followingEnd = Number.isFinite(nextStart) && nextStart > start ? nextStart : start + 0.10;
    const end = Number.isFinite(explicitEnd) ? explicitEnd : followingEnd;
    const shape = ipaToArticulation(phoneme, ipaToViseme(phoneme, null));
    if (shape && end > start) cues.push({ start, end, shape, receivedAt });
  });
  cues.sort((a, b) => a.start - b.start);
}

function latestAt(entries, time) {
  let first = 0;
  let end = entries.length;
  while (first < end) {
    const middle = (first + end) >>> 1;
    if (entries[middle].start <= time) first = middle + 1;
    else end = middle;
  }
  return first - 1;
}

export function joinSpeechParts(parts, language = 'en') {
  const text = parts.filter(Boolean).join(' ');
  if (language !== 'zh') return text;
  return text.replace(/(?<=[\p{Script=Han}。，！？：；、]) +(?=[\p{Script=Han}。，！？：；、])/gu, '');
}

export function captionAt(chunks, words, time, language = 'en') {
  const chunk = chunks[latestAt(chunks, time)];
  if (!chunk || time >= chunk.end) return '';
  const speechTime = chunk.mediaStart + time - chunk.start;
  const index = latestAt(words, speechTime);
  if (index < 0 || speechTime > words[index].end + 0.55) return '';
  const first = index - (index % 7);
  return joinSpeechParts(words.slice(first, first + 7).map(cue => cue.word), language)
    .replace(/\s+([,.!?;:])/g, '$1');
}

function phonemePose(cue, time) {
  const glide = VOWEL_GLIDES[cue.shape];
  if (!glide) return SHAPES[cue.shape];
  const progress = (time - cue.start) / (cue.end - cue.start);
  return blend(SHAPES[glide[0]], SHAPES[glide[1]], ease((progress - 0.18) / 0.70));
}

function amplitudePose(chunks, time) {
  const chunk = chunks[latestAt(chunks, time)];
  if (!chunk || time >= chunk.end || !chunk.levels.length) return REST;
  const frame = Math.max(0, (time - chunk.start) / chunk.step - 0.5);
  const first = Math.min(Math.floor(frame), chunk.levels.length - 1);
  const second = Math.min(first + 1, chunk.levels.length - 1);
  const level = lerp(chunk.levels[first], chunk.levels[second], frame - Math.floor(frame));
  const strength = Math.sqrt(clamp((level - 0.010) / 0.17));
  return [0.77 * strength, REST[1] + 0.16 * strength];
}

export function mouthAtTime(chunks, cues, time) {
  const chunkIndex = latestAt(chunks, time);
  const current = chunks[chunkIndex];
  const playing = current && time < current.end;
  const chunk = playing ? current : chunks[chunkIndex + 1];
  if (!chunk || chunk.start - time > LIP_CLOSURE_LEAD) return null;

  // Stream timestamps exclude any gaps caused by waiting for the next PCM chunk.
  const mediaTime = chunk.mediaStart + time - chunk.start;
  const cueIndex = latestAt(cues, mediaTime);
  const previous = cues[cueIndex];
  const next = cues[cueIndex + 1];
  let pose = amplitudePose(chunks, time + PCM_LEAD);
  if (!playing) {
    pose = blend(REST, pose, ease(1 - (chunk.start - time) / PCM_LEAD));
  } else if (previous && mediaTime < previous.end + CUE_RELEASE) {
    // If this cue arrived during playback, ease out of the amplitude estimate.
    const arrival = ease((time - previous.receivedAt) / CUE_RELEASE);
    const release = ease((mediaTime - previous.end) / CUE_RELEASE);
    pose = blend(pose, phonemePose(previous, mediaTime), arrival * (1 - release));
  }

  if (next) {
    let lead = next.shape === 'MBPV' ? LIP_CLOSURE_LEAD : ARTICULATION_LEAD;
    if (previous && previous.end > next.start - lead) {
      // Give short sounds time to register and keep a lip closure through most of its cue.
      const fraction = previous.shape === 'MBPV' ? 0.22 : 0.68;
      lead = Math.min(lead, (next.start - previous.start) * fraction);
    }
    if (next.start - mediaTime < lead) {
      const onset = chunk.start + next.start - chunk.mediaStart;
      const scheduled = chunks[latestAt(chunks, onset + 1e-6)];
      // The cue can only lead audio in the same uninterrupted portion of the stream.
      if (scheduled && onset < scheduled.end && Math.abs(next.start - (scheduled.mediaStart + onset - scheduled.start)) < 0.002) {
        const arrival = ease((time - next.receivedAt) / CUE_RELEASE);
        const anticipation = ease(1 - (next.start - mediaTime) / lead);
        pose = blend(pose, phonemePose(next, next.start), arrival * anticipation);
      }
    }
  }
  return { mouthOpen: pose[0], mouthWidth: pose[1] };
}
