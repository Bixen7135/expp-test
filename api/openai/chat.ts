const OPENAI_CHAT_ENDPOINT = "https://api.openai.com/v1/chat/completions";
const DEFAULT_MODEL = "gpt-4o-mini";

function parseJsonBody(body: unknown) {
  if (!body) return {};
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return {};
    }
  }
  if (typeof body === "object") return body as Record<string, unknown>;
  return {};
}

export default async function handler(req: any, res: any) {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "OpenAI API key not configured. Set OPENAI_API_KEY in Vercel variables.",
    });
  }

  try {
    const payload = parseJsonBody(req.body);
    const messages = Array.isArray(payload.messages) ? payload.messages : null;

    if (!messages || messages.length === 0) {
      return res.status(400).json({ error: "messages must be a non-empty array" });
    }

    const model = typeof payload.model === "string" ? payload.model : DEFAULT_MODEL;
    const requestBody: Record<string, unknown> = {
      model,
      messages,
    };

    if (typeof payload.temperature === "number") {
      requestBody.temperature = payload.temperature;
    }
    if (typeof payload.max_tokens === "number") {
      requestBody.max_tokens = payload.max_tokens;
    }

    const upstreamResponse = await fetch(OPENAI_CHAT_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(requestBody),
    });

    const upstreamData = await upstreamResponse.json().catch(() => null);
    if (!upstreamResponse.ok) {
      return res.status(upstreamResponse.status).json({
        error:
          upstreamData?.error?.message ||
          upstreamData?.error ||
          "OpenAI request failed",
      });
    }

    return res.status(200).json(upstreamData);
  } catch (error: any) {
    return res.status(500).json({
      error: error?.message || "Failed to process OpenAI request",
    });
  }
}

