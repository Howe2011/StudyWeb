import 'dotenv/config';
import http from 'http';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  attachQuizWebSocketServer,
  gradeBatchAnswers,
  gradeSingleAnswer,
} from './server/quizEngine.ts';
import { parseUserAiConfig, registerAiRoutes } from './server/aiRouter.ts';
import { registerAssistantProviderRoutes } from './server/assistantProviders.ts';
import { registerWebImportRoutes } from './server/webImport.ts';
import {
  HttpSecurityError,
  MAX_ANSWER_LEN,
  MAX_BATCH_ITEMS,
  MAX_QUESTION_LEN,
  authenticateRequest,
  checkRateLimit,
  getClientIp,
  sanitizeErrorMessage,
} from './server/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolvePort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--port' || args[i] === '-p') && args[i + 1]) {
      const n = Number(args[i + 1]);
      if (Number.isFinite(n) && n > 0) return n;
    } else if (args[i].startsWith('--port=')) {
      const n = Number(args[i].slice('--port='.length));
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT);
  if (Number.isFinite(defaultAppPort) && defaultAppPort > 0) {
    return defaultAppPort;
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort) {
    return envPort;
  }
  return 3000;
}

const PORT = resolvePort();

const app = express();
app.use(express.json({ limit: '4mb' }));

registerWebImportRoutes(app);
registerAiRoutes(app);
registerAssistantProviderRoutes(app);

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()),
  });
});

// ============================================================================
// Quiz decks are stored privately per account (Firestore + user-scoped local
// storage) rather than in the shared server SQLite table.
// ============================================================================

const rejectSharedDeckRoute = (_req: Request, res: Response) => {
  res.status(403).json({
    error: 'Quiz decks are stored privately per account.',
  });
};

app.all('/api/quiz/decks', rejectSharedDeckRoute);
app.all('/api/quiz/decks/:id', rejectSharedDeckRoute);

// ============================================================================
// AI Semantic Grading Endpoints (ONLY used during Quiz Answer Grading)
// ============================================================================

app.post('/api/quiz/grade', async (req: Request, res: Response) => {
  try {
    const verifiedUser = await authenticateRequest(req, { required: false });
    const rateKey = verifiedUser ? `uid:${verifiedUser.uid}` : `ip:${getClientIp(req)}`;
    const rate = checkRateLimit('quiz-grade', rateKey, verifiedUser ? 60 : 25, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many grading requests. Wait ${rate.retryAfterSec}s and try again.`,
      });
      return;
    }

    const body = (req.body || {}) as {
      question?: string;
      officialAnswer?: string;
      studentAnswer?: string;
      byok?: unknown;
    };
    const question = String(body.question || '').trim();
    const officialAnswer = String(body.officialAnswer || '').trim();
    const studentAnswer = String(body.studentAnswer || '').trim();
    if (!question || !officialAnswer) {
      res.status(400).json({ error: 'question and officialAnswer are required.' });
      return;
    }
    if (
      question.length > MAX_QUESTION_LEN ||
      officialAnswer.length > MAX_ANSWER_LEN ||
      studentAnswer.length > MAX_ANSWER_LEN
    ) {
      res.status(413).json({ error: 'Question or answer exceeds maximum allowed length.' });
      return;
    }
    const userAiConfig = parseUserAiConfig(body.byok, req.headers);
    const outcome = await gradeSingleAnswer(question, officialAnswer, studentAnswer, userAiConfig);
    res.json(outcome);
  } catch (err) {
    const status = err instanceof HttpSecurityError ? err.status : 500;
    res.status(status).json({
      error: sanitizeErrorMessage(err, 'Grading failed.'),
    });
  }
});

app.post('/api/quiz/grade-batch', async (req: Request, res: Response) => {
  try {
    const verifiedUser = await authenticateRequest(req, { required: false });
    const rateKey = verifiedUser ? `uid:${verifiedUser.uid}` : `ip:${getClientIp(req)}`;
    const rate = checkRateLimit('quiz-grade-batch', rateKey, verifiedUser ? 20 : 8, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many batch grading requests. Wait ${rate.retryAfterSec}s and try again.`,
      });
      return;
    }

    const body = (req.body || {}) as {
      items?: Array<{
        id?: string;
        question?: string;
        officialAnswer?: string;
        studentAnswer?: string;
      }>;
      byok?: unknown;
    };
    if (Array.isArray(body.items) && body.items.length > MAX_BATCH_ITEMS) {
      res.status(413).json({
        error: `Batch too large (${body.items.length} items; max ${MAX_BATCH_ITEMS}).`,
      });
      return;
    }
    const items = Array.isArray(body.items)
      ? body.items.map((it, idx) => ({
          id: String(it?.id || `item_${idx}`).slice(0, 128),
          question: String(it?.question || '').slice(0, MAX_QUESTION_LEN),
          officialAnswer: String(it?.officialAnswer || '').slice(0, MAX_ANSWER_LEN),
          studentAnswer: String(it?.studentAnswer || '').slice(0, MAX_ANSWER_LEN),
        }))
      : [];

    if (!items.length) {
      res.json({ results: [] });
      return;
    }
    const userAiConfig = parseUserAiConfig(body.byok, req.headers);
    const results = await gradeBatchAnswers(items, userAiConfig);
    res.json({ results });
  } catch (err) {
    const status = err instanceof HttpSecurityError ? err.status : 500;
    res.status(status).json({
      error: sanitizeErrorMessage(err, 'Batch grading failed.'),
    });
  }
});

async function startServer() {
  const httpServer = http.createServer(app);
  attachQuizWebSocketServer(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const inAiStudioRuntime =
      process.env.DISABLE_HMR === 'true' ||
      Boolean(process.env.CONTROL_PLANE_PORT || process.env.NGINX_PORT || process.env.APPLET_ID);

    const viteReady = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          allowedHosts: true,
          ...(inAiStudioRuntime
            ? { hmr: false, ws: false, watch: null }
            : { ws: { server: httpServer } }),
        },
        appType: 'spa',
      })
    );

    app.use((req, res, next) => {
      viteReady
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });

    viteReady.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
      process.exit(1);
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`StudyWeb server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start StudyWeb server:', err);
  process.exit(1);
});
