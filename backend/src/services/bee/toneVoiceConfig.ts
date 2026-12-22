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

export const DEFAULT_BEE_TONE = 'Professional, warm, friendly, and understanding';

export const TONE_VOICE_PROFILES: readonly ToneVoiceProfile[] = [
  {
    key: 'default',
    label: DEFAULT_BEE_TONE,
    voiceSettings: {
      stability: 0.62,
      similarityBoost: 0.8,
      style: 0.3,
      speed: 1.0,
      useSpeakerBoost: true,
    },
    fallbackRate: 1.0,
    fallbackPitchOffset: 0.0,
    buildPreviewText: (persona, company) =>
      `Hello, this is ${persona} calling from ${company}. I'm reaching out to check in on your recent service and help you review your warranty coverage options.`,
  },
] as const;

export function resolveToneVoiceProfile(_tone?: string | null): ToneVoiceProfile {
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
