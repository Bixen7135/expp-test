import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import OpenAI from "openai";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { writeFile, readFile, unlink } from "node:fs/promises";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);

const envCandidates = [
  resolve(process.cwd(), ".env"),
  resolve(process.cwd(), "backend/.env"),
  resolve(__dirname, "../.env"),
];

let envLoaded = false;
for (const envPath of envCandidates) {
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath });
    envLoaded = true;
    break;
  }
}
if (!envLoaded) {
  dotenv.config();
}

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

if (!process.env.OPENAI_API_KEY) {
  console.warn(
    "WARNING: OPENAI_API_KEY environment variable is not set. OpenAI features will not work."
  );
}

type Question = {
  text?: string;
  context?: string;
  instructions?: string;
  type?: string;
  answers?: string[];
  solution?: string;
  learningOutcome?: string;
};

type DocumentOptions = {
  includeSolutions?: boolean;
  includeAnswers?: boolean;
  includeAnswerSpaces?: boolean;
  includeInstructions?: boolean;
  includeContext?: boolean;
  includeLearningOutcomes?: boolean;
};

function normalizeMathForPandoc(input: string) {
  return input
    .replace(/\\\(([\s\S]*?)\\\)/g, "$$$1$$")
    .replace(/\\\[([\s\S]*?)\\\]/g, "$$$$\n$1\n$$$$");
}

function tasksToMarkdown(
  tasks: Question[],
  opts: DocumentOptions = {},
  title = "Task Sheet"
) {
  const lines: string[] = [];
  lines.push(`# ${title}`, "");

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    lines.push(`${i + 1}) ${task.text ?? ""}`);
    if (opts.includeContext && task.context) lines.push(`*Context:* ${task.context}`);
    if (opts.includeInstructions && task.instructions) {
      lines.push(`*Instructions:* ${task.instructions}`);
    }
    if (opts.includeLearningOutcomes && task.learningOutcome) {
      lines.push(`*Learning outcome:* ${task.learningOutcome}`);
    }
    lines.push("");
  }

  if (opts.includeSolutions || opts.includeAnswers) {
    lines.push("\\newpage", "# Solutions and Answers", "");
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      lines.push(`## Task ${i + 1}`, "");
      if (opts.includeSolutions && task.solution) {
        lines.push("**Solution.**", "", task.solution || "", "");
      }
    }
  }

  return lines.join("\n");
}

const app = express();

const frontendUrl = process.env.FRONTEND_URL;
const corsOrigin = frontendUrl
  ? frontendUrl
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
  : true;

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  })
);

app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/export", async (req, res) => {
  try {
    const { tasks, options, title = "Task Sheet", format = "docx" } = req.body as {
      tasks: Question[];
      options?: DocumentOptions;
      title?: string;
      format?: "docx" | "pdf";
    };

    if (!Array.isArray(tasks) || tasks.length === 0) {
      return res.status(400).json({ error: "tasks must be a non-empty array" });
    }

    const mdRaw = tasksToMarkdown(tasks, options || {}, title);
    const md = normalizeMathForPandoc(mdRaw);

    const tmpMd = join(tmpdir(), `tasks_${Date.now()}.md`);
    const outFile = join(tmpdir(), `tasks_${Date.now()}.${format}`);

    await writeFile(tmpMd, md, "utf8");

    const baseArgs = [
      "-f",
      "markdown+tex_math_dollars+tex_math_single_backslash",
      tmpMd,
      "-o",
      outFile,
    ];

    if (format === "pdf") {
      baseArgs.push("--pdf-engine=xelatex");
    }

    await execFileAsync("pandoc", baseArgs, {
      maxBuffer: 200 * 1024 * 1024,
      timeout: 2 * 60 * 1000,
    });

    const fileBuffer = await readFile(outFile);
    if (format === "docx") {
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${title.replace(/\s+/g, "_")}.docx"`
      );
    } else {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${title.replace(/\s+/g, "_")}.pdf"`
      );
    }

    res.send(fileBuffer);

    await unlink(tmpMd).catch(() => {});
    await unlink(outFile).catch(() => {});
  } catch (error: any) {
    console.error("Export error:", error);
    const errorMessage = String(error?.message || "");
    const requestedFormat = String(req.body?.format || "docx");

    if (/pandoc/i.test(errorMessage) && /not found|ENOENT/i.test(errorMessage)) {
      return res.status(500).json({
        error: "Pandoc is not installed on the server runtime.",
      });
    }

    if (
      requestedFormat === "pdf" &&
      /xelatex|pdflatex|latex|not found|ENOENT/i.test(errorMessage)
    ) {
      return res.status(500).json({
        error:
          "PDF export requires a LaTeX engine (for example xelatex). Install TeX Live or export as DOCX.",
      });
    }

    res.status(500).json({ error: error?.message || "export failed" });
  }
});

app.post("/api/openai/chat", async (req, res) => {
  try {
    if (!openai || !process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        error:
          "OpenAI API key not configured. Please set OPENAI_API_KEY environment variable.",
      });
    }

    const { messages, model = "gpt-4o-mini", temperature, max_tokens } = req.body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "messages must be a non-empty array" });
    }

    const completion = await openai.chat.completions.create({
      model,
      messages,
      ...(temperature !== undefined && { temperature }),
      ...(max_tokens !== undefined && { max_tokens }),
    });

    res.json(completion);
  } catch (error: any) {
    console.error("OpenAI API error:", error);

    if (error.status === 401) {
      return res.status(401).json({ error: "Invalid OpenAI API key" });
    }
    if (error.status === 429) {
      return res.status(429).json({ error: "OpenAI API rate limit exceeded" });
    }
    if (error.status === 500) {
      return res.status(502).json({ error: "OpenAI API service error" });
    }

    res.status(500).json({
      error: error?.message || "Failed to process OpenAI request",
    });
  }
});

const frontendDistPath = resolve(__dirname, "../../frontend/dist");
const hasFrontendBuild = existsSync(frontendDistPath);

if (hasFrontendBuild) {
  app.use(express.static(frontendDistPath));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/")) {
      return next();
    }
    res.sendFile(resolve(frontendDistPath, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.status(200).send("API is running. Frontend build not found yet.");
  });
}

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const HOST = process.env.HOST || "0.0.0.0";

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
  if (hasFrontendBuild) {
    console.log(`Serving frontend from ${frontendDistPath}`);
  } else {
    console.log("Frontend static build not found. Run frontend build for production.");
  }
});
