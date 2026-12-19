export class AiError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'AiError';
    this.status = status;
  }
}

function truncate(text, len = 300) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > len ? `${s.slice(0, len)}…` : s;
}

/** Extract a JSON object from an AI reply (handles ```json fences and prose). */
export function extractJson(text) {
  if (!text || typeof text !== 'string') throw new AiError('رد الذكاء الاصطناعي فارغ');
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    /* try substring */
  }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const slice = t.slice(start, end + 1);
    try {
      return JSON.parse(slice);
    } catch {
      try {
        return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1'));
      } catch {
        /* fallthrough */
      }
    }
  }
  throw new AiError('تعذّر قراءة رد الذكاء الاصطناعي بصيغة JSON');
}

/**
 * OpenAI-compatible AI client (chat completions + image generations).
 * Endpoint base is configurable via AI_BASE_URL so any compatible provider works.
 */
export class AiClient {
  constructor({ apiKey, baseUrl = 'https://api.openai.com/v1', model = 'gpt-4o-mini', imageModel = '', timeoutMs = 120000, fetchImpl = fetch }) {
    this.apiKey = apiKey;
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.model = model;
    this.imageModel = imageModel;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  get configured() {
    return Boolean(this.apiKey);
  }

  get imagesConfigured() {
    return Boolean(this.apiKey && this.imageModel);
  }

  async chat(messages, { temperature = 0.4, json = false, maxTokens = 4096 } = {}) {
    if (!this.apiKey) throw new AiError('AI_API_KEY غير مهيأ على الخادم');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature,
          max_tokens: maxTokens,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new AiError(`AI API (${res.status}): ${truncate(text) || res.statusText}`, res.status);
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) throw new AiError('AI API أرجع رداً فارغاً');
      return content;
    } catch (err) {
      if (err?.name === 'AbortError') throw new AiError('انتهت مهلة الاتصال بالذكاء الاصطناعي');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async json(messages, opts = {}) {
    const text = await this.chat(messages, { ...opts, json: true });
    return extractJson(text);
  }

  /** Generate a raster image from a text prompt. Returns {buffer, contentType}. */
  async generateImage(prompt, { size = '1024x1024' } = {}) {
    if (!this.apiKey) throw new AiError('AI_API_KEY غير مهيأ على الخادم');
    if (!this.imageModel) throw new AiError('AI_IMAGE_MODEL غير مهيأ');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: this.imageModel, prompt, n: 1, size }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new AiError(`AI Images API (${res.status}): ${truncate(text) || res.statusText}`, res.status);
      }
      const data = await res.json();
      const item = data?.data?.[0];
      if (!item) throw new AiError('AI Images API لم يُرجع صورة');
      if (item.b64_json) {
        return { buffer: Buffer.from(item.b64_json, 'base64'), contentType: 'image/png' };
      }
      if (item.url) {
        const imgRes = await this.fetchImpl(item.url);
        if (!imgRes.ok) throw new AiError('تعذّر تنزيل الصورة من مزوّد الذكاء الاصطناعي');
        const buffer = Buffer.from(await imgRes.arrayBuffer());
        const contentType = (imgRes.headers.get('content-type') || 'image/png').split(';')[0].trim();
        return { buffer, contentType };
      }
      throw new AiError('AI Images API أرجع استجابة غير مفهومة');
    } catch (err) {
      if (err?.name === 'AbortError') throw new AiError('انتهت مهلة توليد الصور');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
