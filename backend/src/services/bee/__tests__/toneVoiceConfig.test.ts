import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildTonePreviewText,
  resolveToneVoiceProfile,
  resolveToneVoiceSettings,
  synthesizeElevenLabsPreview,
  TONE_VOICE_PROFILES,
} from '../toneVoiceConfig';
import { resolveVapiVoiceConfig } from '../engines/vapiVoiceEngine';

const ALL_TONES = [
  'Warm, consultative, empathetic',
  'Professional, direct, concise',
  'Friendly, energetic, proactive',
  'Supportive, reassuring, patient',
] as const;

const VOICE_IDS = [
  'bxiObU1YDrf7lrFAyV99', // Ashley
  'gYGXjks6FzTWwNQ6X7hC', // Monique
  'EzYPtQ0Q95D22ZYQsPLX', // Hope
  'eVbXsk380msCd98VvvmQ', // Brady
  '8GmsjNWRZ3Rk8VmRpvBZ', // Daniel
  'UL7YtIO1odGIVqCrjI0U', // Rich
];

describe('toneVoiceConfig', () => {
  const originalApiKey = process.env.ELEVENLABS_API_KEY;
  const originalFetch = global.fetch;

  afterEach(() => {
    process.env.ELEVENLABS_API_KEY = originalApiKey;
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('defines distinct voice settings and preview copy for every tone', () => {
    const profiles = ALL_TONES.map((t) => resolveToneVoiceProfile(t));

    // Unique keys and unique (stability, style, speed) tuples
    const keys = new Set(profiles.map((p) => p.key));
    const signatures = new Set(
      profiles.map((p) => `${p.voiceSettings.stability}|${p.voiceSettings.style}|${p.voiceSettings.speed}`)
    );
    const texts = new Set(profiles.map((p) => p.buildPreviewText('Hope', 'ServWave')));

    expect(keys.size).toBe(4);
    expect(signatures.size).toBe(4);
    expect(texts.size).toBe(4);
  });

  it('produces noticeable and appropriate differences matching each tone description', () => {
    const warm = resolveToneVoiceSettings('Warm, consultative, empathetic');
    const professional = resolveToneVoiceSettings('Professional, direct, concise');
    const friendly = resolveToneVoiceSettings('Friendly, energetic, proactive');
    const supportive = resolveToneVoiceSettings('Supportive, reassuring, patient');

    // Professional: highest stability (steady, consistent) & lowest style (direct, minimal embellishment)
    expect(professional.stability).toBeGreaterThan(warm.stability);
    expect(professional.stability).toBeGreaterThan(supportive.stability);
    expect(professional.stability).toBeGreaterThan(friendly.stability);
    expect(professional.style).toBeLessThan(warm.style);
    expect(professional.style).toBeLessThan(supportive.style);
    expect(professional.style).toBeLessThan(friendly.style);
    expect(professional.speed).toBeGreaterThan(warm.speed);

    // Friendly, energetic, proactive: fastest speed, highest expressiveness (style), lowest stability
    expect(friendly.speed).toBeGreaterThan(professional.speed);
    expect(friendly.speed).toBeGreaterThan(warm.speed);
    expect(friendly.speed).toBeGreaterThan(supportive.speed);
    expect(friendly.style).toBeGreaterThan(warm.style);
    expect(friendly.style).toBeGreaterThan(supportive.style);
    expect(friendly.style).toBeGreaterThan(professional.style);
    expect(friendly.stability).toBeLessThan(warm.stability);

    // Supportive, reassuring, patient: slowest, unhurried pace and calmer stability than warm/friendly
    expect(supportive.speed).toBeLessThan(warm.speed);
    expect(supportive.speed).toBeLessThan(professional.speed);
    expect(supportive.speed).toBeLessThan(friendly.speed);
    expect(supportive.stability).toBeGreaterThan(warm.stability);

    // Meaningful spread between slowest/calmest and fastest/most expressive
    expect(friendly.speed - supportive.speed).toBeGreaterThanOrEqual(0.2);
    expect(friendly.style - professional.style).toBeGreaterThanOrEqual(0.5);
    expect(professional.stability - friendly.stability).toBeGreaterThanOrEqual(0.4);
  });

  it('resolves exact labels, partial keywords, and falls back to warm when empty', () => {
    expect(resolveToneVoiceProfile('PROFESSIONAL, direct').key).toBe('professional');
    expect(resolveToneVoiceProfile('energetic').key).toBe('friendly');
    expect(resolveToneVoiceProfile('patient').key).toBe('supportive');
    expect(resolveToneVoiceProfile('').key).toBe('warm');
    expect(resolveToneVoiceProfile(undefined).key).toBe('warm');
    expect(TONE_VOICE_PROFILES).toHaveLength(4);
  });

  it('builds distinct preview text containing persona and company name', () => {
    for (const tone of ALL_TONES) {
      const text = buildTonePreviewText({
        tone,
        personaName: 'Brady',
        companyName: 'Acme HVAC',
      });
      expect(text).toContain('Brady');
      expect(text).toContain('Acme HVAC');
    }
  });

  it('forwards exact voiceId and tone voice_settings to ElevenLabs TTS preview', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
    });
    global.fetch = fetchMock as any;

    const result = await synthesizeElevenLabsPreview({
      voiceId: 'EzYPtQ0Q95D22ZYQsPLX',
      tone: 'Friendly, energetic, proactive',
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
      stability: 0.35,
      similarity_boost: 0.75,
      style: 0.7,
      speed: 1.1,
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
      tone: 'Supportive, reassuring, patient',
      personaName: 'Ashley',
      companyName: 'ServWave',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('ElevenLabs HTTP 402');
      expect(result.voiceSettings.speed).toBe(0.9);
      expect(result.previewText).toContain('Ashley');
    }
  });
});

describe('vapiVoiceEngine resolveVapiVoiceConfig', () => {
  it('uses 11labs eleven_turbo_v2_5 and exact tone settings for every configured Voice ID', () => {
    for (const voiceId of VOICE_IDS) {
      for (const tone of ALL_TONES) {
        const expected = resolveToneVoiceSettings(tone);
        const cfg = resolveVapiVoiceConfig(voiceId, 'Emma', tone);
        expect(cfg).toEqual({
          provider: '11labs',
          voiceId,
          model: 'eleven_turbo_v2_5',
          ...expected,
        });
      }
    }
  });
});
