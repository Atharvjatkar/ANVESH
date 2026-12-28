export interface TtsPlaybackResult {
  source: 'sarvam-ai' | 'built-in-fallback';
  model: string;
  fallbackReason: string | null;
}

let activeAudio: HTMLAudioElement | null = null;

export function stopActiveAudio(): void {
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.currentTime = 0;
    activeAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export async function speakWithSarvamTts(
  text: string,
  targetLanguageCode: string,
  apiKey?: string
): Promise<TtsPlaybackResult> {
  stopActiveAudio();

  const res = await fetch('/api/ai/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      targetLanguageCode,
      apiKey,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `TTS request failed (${res.status})`);
  }

  if (data.audioBase64) {
    const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
    activeAudio = audio;
    await audio.play();
    return {
      source: data.source,
      model: data.model,
      fallbackReason: data.fallbackReason || null,
    };
  }

  // Fallback to browser Web Speech if server had no key
  if (typeof window !== 'undefined' && 'speechSynthesis' in window && data.text) {
    const utter = new SpeechSynthesisUtterance(data.text);
    utter.lang = targetLanguageCode || 'en-IN';
    window.speechSynthesis.speak(utter);
  }

  return {
    source: 'built-in-fallback',
    model: data.model || 'browser-speech-fallback',
    fallbackReason: data.fallbackReason || null,
  };
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio'));
    reader.readAsDataURL(blob);
  });
}
