import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildTonePreviewText,
  DEFAULT_BEE_TONE,
  resolveToneVoiceProfile,
  resolveToneVoiceSettings,
  synthesizeElevenLabsPreview,
  TONE_VOICE_PROFILES,
} from '../toneVoiceConfig';
import { resolveVapiVoiceConfig } from '../engines/vapiVoiceEngine';

const VOICE_IDS = [
  'bxiObU1YDrf7lrFAyV99', // Ashley
  'gYGXjks6FzTWwNQ6X7hC', // Monique
  'EzYPtQ0Q95D22ZYQsPLX', // Hope
  'eVbXsk380msCd98VvvmQ', // Brady
  '8GmsjNWRZ3Rk8VmRpvBZ', // Daniel
  'UL7YtIO1odGIVqCrjI0U', // Rich
];

describe('toneVoiceConfig (unified Professional, warm, friendly, and understanding tone)', () => {
  const originalApiKey = process.env.ELEVENLABS_API_KEY;
  const originalFetch = global.fetch;

  afterEach(() => {
    process.env.ELEVENLABS_API_KEY = originalApiKey;
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('uses one unified Professional, warm, friendly, and understanding profile for all inputs', () => {
    expect(TONE_VOICE_PROFILES).toHaveLength(1);
    expect(DEFAULT_BEE_TONE).toBe('Professional, warm, friendly, and understanding');

    const base = resolveToneVoiceProfile(DEFAULT_BEE_TONE);
    expect(base.label).toBe(DEFAULT_BEE_TONE);
    expect(base.voiceSettings).toEqual({
      stability: 0.62,
      similarityBoost: 0.8,
      style: 0.3,
      speed: 1.0,
      useSpeakerBoost: true,
    });

    for (const legacyTone of [
      undefined,
      '',
      'Warm, consultative, empathetic',
      'Professional, direct, concise',
      'Friendly, energetic, proactive',
      'Supportive, reassuring, patient',
    ]) {
      expect(resolveToneVoiceProfile(legacyTone)).toEqual(base);
      expect(resolveToneVoiceSettings(legacyTone)).toEqual(base.voiceSettings);
    }
  });

  it('builds preview text containing persona and company name', () => {
    const text = buildTonePreviewText({
      tone: DEFAULT_BEE_TONE,
      personaName: 'Brady',
      companyName: 'Acme HVAC',
    });
    expect(text).toContain('Brady');
    expect(text).toContain('Acme HVAC');
  });

  it('forwards exact voiceId and unified voice_settings to ElevenLabs TTS preview', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    });
    global.fetch = fetchMock as any;

    const result = await synthesizeElevenLabsPreview({
      voiceId: 'EzYPtQ0Q95D22ZYQsPLX',
      tone: DEFAULT_BEE_TONE,
      personaName: 'Hope',
      companyName: 'ServWave',
    });

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.elevenlabs.io/v1/text-to-speech/EzYPtQ0Q95D22ZYQsPLX');
    const body = JSON.parse(init.body);
    expect(body.model_id).toBe('eleven_turbo_v2_5');
    expect(body.voice_settings).toEqual({
      stability: 0.62,
      similarity_boost: 0.8,
      style: 0.3,
      speed: 1.0,
      use_speaker_boost: true,
    });
  });

  it('returns fallback metadata when ElevenLabs returns HTTP 402', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ detail: { code: 'paid_plan_required' } }),
    }) as any;

    const result = await synthesizeElevenLabsPreview({
      voiceId: 'bxiObU1YDrf7lrFAyV99',
      tone: DEFAULT_BEE_TONE,
      personaName: 'Ashley',
      companyName: 'ServWave',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('ElevenLabs HTTP 402');
      expect(result.voiceSettings.speed).toBe(1.0);
      expect(result.previewText).toContain('Ashley');
    }
  });
});

describe('vapiVoiceEngine resolveVapiVoiceConfig', () => {
  it('uses 11labs eleven_turbo_v2_5 and unified tone settings for every configured Voice ID', () => {
    const expected = resolveToneVoiceSettings(DEFAULT_BEE_TONE);
    for (const voiceId of VOICE_IDS) {
      const cfg = resolveVapiVoiceConfig(voiceId, 'Emma', DEFAULT_BEE_TONE);
      expect(cfg).toEqual({
        provider: '11labs',
        voiceId,
        model: 'eleven_turbo_v2_5',
        ...expected,
      });
    }
  });
});
