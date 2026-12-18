import { logger } from '../../lib/logger';

export interface ElevenLabsVoiceSettings {
  stability: number;
  similarityBoost: number;
  style: number;
  speed: number;
  useSpeakerBoost: boolean;
}

export interface ToneVoiceProfile {
  key: string;
  label: string;
  voiceSettings: ElevenLabsVoiceSettings;
  fallbackRate: number;
  fallbackPitchOffset: number;
  buildPreviewText: (personaName: string, companyName: string) => string;
}

export const TONE_VOICE_PROFILES: readonly ToneVoiceProfile[] = [
  {
    key: 'warm',
    label: 'Warm, consultative, empathetic',
    voiceSettings: {
      stability: 0.48,
      similarityBoost: 0.75,
      style: 0.4,
      speed: 0.97,
      useSpeakerBoost: true,
    },
    fallbackRate: 0.96,
    fallbackPitchOffset: 0.03,
    buildPreviewText: (persona, company) =>
      `Hi there, this is ${persona} calling from ${company}. I just wanted to gently check in on your recent service and make sure everything is running smoothly and covered for peace of mind.`,
  },
  {
    key: 'professional',
    label: 'Professional, direct, concise',
    voiceSettings: {
      stability: 0.8,
      similarityBoost: 0.8,
      style: 0.1,
      speed: 1.05,
      useSpeakerBoost: true,
    },
    fallbackRate: 1.06,
    fallbackPitchOffset: -0.02,
    buildPreviewText: (persona, company) =>
      `Hello, this is ${persona} with ${company}. I am calling regarding your upcoming warranty expiration and can review your coverage options in under a minute.`,
  },
  {
    key: 'friendly',
    label: 'Friendly, energetic, proactive',
    voiceSettings: {
      stability: 0.35,
      similarityBoost: 0.75,
      style: 0.7,
      speed: 1.1,
      useSpeakerBoost: true,
    },
    fallbackRate: 1.1,
    fallbackPitchOffset: 0.08,
    buildPreviewText: (persona, company) =>
      `Hey! This is ${persona} over at ${company}! I have great news—you are eligible for our loyalty warranty extension with some awesome perks and priority protection!`,
  },
  {
    key: 'supportive',
    label: 'Supportive, reassuring, patient',
    voiceSettings: {
      stability: 0.65,
      similarityBoost: 0.8,
      style: 0.3,
      speed: 0.9,
      useSpeakerBoost: true,
    },
    fallbackRate: 0.9,
    fallbackPitchOffset: -0.01,
    buildPreviewText: (persona, company) =>
      `Hello, this is ${persona} from ${company}. Please take your time—I am just calling to walk you through your warranty coverage clearly and answer any questions, with no rush at all.`,
  },
] as const;

export function resolveToneVoiceProfile(tone?: string | null): ToneVoiceProfile {
  const normalized = (tone || '').toLowerCase().trim();
  if (!normalized) return TONE_VOICE_PROFILES[0];

  const exact = TONE_VOICE_PROFILES.find((p) => p.label.toLowerCase() === normalized);
  if (exact) return exact;

  if (normalized.includes('professional') || normalized.includes('direct') || normalized.includes('concise')) {
    return TONE_VOICE_PROFILES[1];
  }
  if (normalized.includes('friendly') || normalized.includes('energetic') || normalized.includes('proactive')) {
    return TONE_VOICE_PROFILES[2];
  }
  if (normalized.includes('supportive') || normalized.includes('reassuring') || normalized.includes('patient')) {
    return TONE_VOICE_PROFILES[3];
  }
  return TONE_VOICE_PROFILES[0];
}

export function resolveToneVoiceSettings(tone?: string | null): ElevenLabsVoiceSettings {
  return resolveToneVoiceProfile(tone).voiceSettings;
}

export function buildTonePreviewText(params: {
  tone?: string | null;
  personaName?: string | null;
  companyName?: string | null;
}): string {
  const profile = resolveToneVoiceProfile(params.tone);
  const persona = (params.personaName || '').trim() || 'Rachel';
  const company = (params.companyName || '').trim() || 'our team';
  return profile.buildPreviewText(persona, company);
}

const PREVIEW_CACHE_MAX = 80;
const previewAudioCache = new Map<string, Buffer>();

export async function synthesizeElevenLabsPreview(params: {
  voiceId: string;
  tone?: string | null;
  personaName?: string | null;
  companyName?: string | null;
}): Promise<
  | { ok: true; audio: Buffer; previewText: string; voiceSettings: ElevenLabsVoiceSettings }
  | { ok: false; previewText: string; voiceSettings: ElevenLabsVoiceSettings; reason: string }
> {
  const profile = resolveToneVoiceProfile(params.tone);
  const previewText = buildTonePreviewText(params);
  const voiceSettings = profile.voiceSettings;
  const voiceId = (params.voiceId || '').trim();

  if (!/^[a-zA-Z0-9]{10,40}$/.test(voiceId)) {
    return { ok: false, previewText, voiceSettings, reason: 'Invalid ElevenLabs voice ID' };
  }

  const apiKey = (process.env.ELEVENLABS_API_KEY || '').trim().replace(/^["']|["']$/g, '');
  if (!apiKey) {
    return { ok: false, previewText, voiceSettings, reason: 'ELEVENLABS_API_KEY is not configured' };
  }

  const cacheKey = `${voiceId}|${profile.key}|${(params.personaName || '').trim()}|${(params.companyName || '').trim()}`;
  const cached = previewAudioCache.get(cacheKey);
  if (cached) {
    return { ok: true, audio: cached, previewText, voiceSettings };
  }

  try {
    const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: previewText,
        model_id: 'eleven_turbo_v2_5',
        voice_settings: {
          stability: voiceSettings.stability,
          similarity_boost: voiceSettings.similarityBoost,
          style: voiceSettings.style,
          speed: voiceSettings.speed,
          use_speaker_boost: voiceSettings.useSpeakerBoost,
        },
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      logger.warn(`[ElevenLabsPreview] HTTP ${resp.status} for voice ${voiceId}: ${errText.slice(0, 200)}`);
      return { ok: false, previewText, voiceSettings, reason: `ElevenLabs HTTP ${resp.status}` };
    }

    const arrayBuf = await resp.arrayBuffer();
    const audio = Buffer.from(arrayBuf);
    if (audio.length === 0) {
      return { ok: false, previewText, voiceSettings, reason: 'Empty audio response' };
    }

    if (previewAudioCache.size >= PREVIEW_CACHE_MAX) {
      const oldestKey = previewAudioCache.keys().next().value;
      if (oldestKey) previewAudioCache.delete(oldestKey);
    }
    previewAudioCache.set(cacheKey, audio);

    return { ok: true, audio, previewText, voiceSettings };
  } catch (err: any) {
    logger.warn(`[ElevenLabsPreview] Request failed for voice ${voiceId}: ${err?.message || err}`);
    return { ok: false, previewText, voiceSettings, reason: err?.message || 'Request failed' };
  }
}
