import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { parseQuizInputText } from '../src/lib/quizMcq.ts';

export interface StoredQuizCard {
  id: string;
  deckId: string;
  question: string;
  answer: string;
  section: string;
  position: number;
  options?: string[];
  correctIndex?: number;
}

export interface StoredQuizDeckSummary {
  id: string;
  title: string;
  subject: string;
  cardCount: number;
  sections: Array<{ name: string; count: number }>;
  createdAt: string;
}

export interface StoredQuizDeckDetail extends StoredQuizDeckSummary {
  cards: StoredQuizCard[];
}

export interface ParsedCsvCard {
  question: string;
  answer: string;
  section: string;
  options?: string[];
  correctIndex?: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'studydeck_quiz.db');

let dbInstance: DatabaseSync | null = null;

export function getQuizDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS quiz_decks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT 'General',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quiz_cards (
      id TEXT PRIMARY KEY,
      deck_id TEXT NOT NULL,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      section TEXT NOT NULL DEFAULT 'General',
      position INTEGER NOT NULL DEFAULT 0,
      options_json TEXT,
      correct_index INTEGER,
      FOREIGN KEY (deck_id) REFERENCES quiz_decks(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_quiz_cards_deck_pos
      ON quiz_cards (deck_id, position);
  `);

  // Migrate existing SQLite DBs created before subject existed on quiz_decks
  const deckCols = db.prepare('PRAGMA table_info(quiz_decks)').all() as Array<{ name: string }>;
  if (!deckCols.some((c) => c.name === 'subject')) {
    db.exec("ALTER TABLE quiz_decks ADD COLUMN subject TEXT NOT NULL DEFAULT 'General'");
  }

  // Migrate existing SQLite DBs created before options_json or correct_index existed
  const cols = db.prepare('PRAGMA table_info(quiz_cards)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'options_json')) {
    db.exec('ALTER TABLE quiz_cards ADD COLUMN options_json TEXT');
  }
  if (!cols.some((c) => c.name === 'correct_index')) {
    db.exec('ALTER TABLE quiz_cards ADD COLUMN correct_index INTEGER');
  }

  dbInstance = db;
  return db;
}

/**
 * Parses CSV (standard or MCQ columns) as well as pasted MCQ text blocks (`Q:`, `A)`, `Answer:`).
 */
export function parseCsvCards(csvText: string): ParsedCsvCard[] {
  const parsed = parseQuizInputText(csvText);
  return parsed.cards;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeSubjectName(subject?: string): string {
  const clean = String(subject || '').trim().slice(0, 80);
  return clean || 'General';
}

export function listDecks(): StoredQuizDeckSummary[] {
  const db = getQuizDb();
  const deckRows = db
    .prepare('SELECT id, title, subject, created_at FROM quiz_decks ORDER BY created_at DESC')
    .all() as Array<{ id: string; title: string; subject?: string; created_at: string }>;

  const secStmt = db.prepare(`
    SELECT section, COUNT(*) AS cnt
    FROM quiz_cards
    WHERE deck_id = ?
    GROUP BY section
    ORDER BY MIN(position) ASC
  `);

  return deckRows.map((d) => {
    const secRows = secStmt.all(d.id) as Array<{ section: string; cnt: number }>;
    const sections = secRows.map((s) => ({
      name: s.section || 'General',
      count: Number(s.cnt || 0),
    }));
    const cardCount = sections.reduce((sum, s) => sum + s.count, 0);
    return {
      id: d.id,
      title: d.title,
      subject: normalizeSubjectName(d.subject),
      cardCount,
      sections,
      createdAt: d.created_at,
    };
  });
}

function resolveStoredCorrectIndex(
  opts: string[] | undefined,
  answer: string,
  providedIndex?: number | null
): number | undefined {
  if (!opts || opts.length < 2) return undefined;
  if (
    typeof providedIndex === 'number' &&
    Number.isInteger(providedIndex) &&
    providedIndex >= 0 &&
    providedIndex < opts.length
  ) {
    return providedIndex;
  }
  const cleanAns = String(answer || '').trim();
  const exactIdx = opts.findIndex((o) => o === cleanAns);
  if (exactIdx >= 0) return exactIdx;
  const ciIdx = opts.findIndex((o) => o.toLowerCase() === cleanAns.toLowerCase());
  return ciIdx >= 0 ? ciIdx : 0;
}

export function getDeckById(deckId: string): StoredQuizDeckDetail | null {
  const db = getQuizDb();
  const deck = db
    .prepare('SELECT id, title, subject, created_at FROM quiz_decks WHERE id = ?')
    .get(deckId) as { id: string; title: string; subject?: string; created_at: string } | undefined;

  if (!deck) return null;

  const cards = db
    .prepare(
      `SELECT id, deck_id, question, answer, section, position, options_json, correct_index
       FROM quiz_cards
       WHERE deck_id = ?
       ORDER BY position ASC`
    )
    .all(deckId) as Array<{
    id: string;
    deck_id: string;
    question: string;
    answer: string;
    section: string;
    position: number;
    options_json?: string | null;
    correct_index?: number | null;
  }>;

  const secMap = new Map<string, number>();
  const mappedCards: StoredQuizCard[] = cards.map((c) => {
    const sec = (c.section || 'General').trim() || 'General';
    secMap.set(sec, (secMap.get(sec) || 0) + 1);
    let options: string[] | undefined;
    if (c.options_json) {
      try {
        const raw = JSON.parse(c.options_json);
        if (Array.isArray(raw) && raw.length >= 2) {
          options = raw.map((x) => String(x || '').trim()).filter(Boolean);
        }
      } catch {
        options = undefined;
      }
    }
    const correctIndex = resolveStoredCorrectIndex(options, c.answer, c.correct_index);
    return {
      id: c.id,
      deckId: c.deck_id,
      question: c.question,
      answer: options && typeof correctIndex === 'number' ? options[correctIndex] : c.answer,
      section: sec,
      position: c.position,
      ...(options && options.length >= 2 ? { options, correctIndex } : {}),
    };
  });

  return {
    id: deck.id,
    title: deck.title,
    subject: normalizeSubjectName(deck.subject),
    cardCount: mappedCards.length,
    sections: Array.from(secMap.entries()).map(([name, count]) => ({ name, count })),
    createdAt: deck.created_at,
    cards: mappedCards,
  };
}

export function createDeck(
  title: string,
  cards: ParsedCsvCard[],
  subject = 'General'
): StoredQuizDeckDetail {
  const cleanTitle = String(title || '').trim().slice(0, 140);
  if (!cleanTitle) {
    throw new Error('Deck title is required.');
  }
  if (!cards.length) {
    throw new Error('At least one valid question/answer row is required.');
  }

  const cleanSubject = normalizeSubjectName(subject);
  const db = getQuizDb();
  const deckId = makeId('deck');
  const createdAt = new Date().toISOString();

  const insertDeck = db.prepare(
    'INSERT INTO quiz_decks (id, title, subject, created_at) VALUES (?, ?, ?, ?)'
  );
  const insertCard = db.prepare(
    'INSERT INTO quiz_cards (id, deck_id, question, answer, section, position, options_json, correct_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );

  db.exec('BEGIN');
  try {
    insertDeck.run(deckId, cleanTitle, cleanSubject, createdAt);
    cards.forEach((c, idx) => {
      const q = String(c.question || '').trim();
      const rawA = String(c.answer || '').trim();
      const sec = String(c.section || '').trim() || 'General';
      const opts = Array.isArray(c.options)
        ? c.options.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const hasOpts = opts.length >= 2;
      const correctIdx = hasOpts ? resolveStoredCorrectIndex(opts, rawA, c.correctIndex) ?? 0 : null;
      const a = hasOpts && correctIdx !== null && opts[correctIdx] ? opts[correctIdx] : rawA;
      const optionsJson = hasOpts ? JSON.stringify(opts) : null;
      if (q && a) {
        insertCard.run(makeId('card'), deckId, q, a, sec, idx, optionsJson, correctIdx);
      }
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const created = getDeckById(deckId);
  if (!created) {
    throw new Error('Failed to load created deck.');
  }
  return created;
}

export function updateDeckMeta(
  deckId: string,
  updates: { title?: string; subject?: string }
): StoredQuizDeckDetail | null {
  const db = getQuizDb();
  const existing = getDeckById(deckId);
  if (!existing) return null;

  const nextTitle =
    typeof updates.title === 'string' && updates.title.trim()
      ? updates.title.trim().slice(0, 140)
      : existing.title;
  const nextSubject =
    typeof updates.subject === 'string'
      ? normalizeSubjectName(updates.subject)
      : existing.subject;

  db.prepare('UPDATE quiz_decks SET title = ?, subject = ? WHERE id = ?').run(
    nextTitle,
    nextSubject,
    deckId
  );

  return getDeckById(deckId);
}

export function updateDeckFull(
  deckId: string,
  updates: { title?: string; subject?: string; cards?: ParsedCsvCard[] }
): StoredQuizDeckDetail | null {
  const db = getQuizDb();
  const existing = getDeckById(deckId);
  if (!existing) return null;

  const nextTitle =
    typeof updates.title === 'string' && updates.title.trim()
      ? updates.title.trim().slice(0, 140)
      : existing.title;
  const nextSubject =
    typeof updates.subject === 'string'
      ? normalizeSubjectName(updates.subject)
      : existing.subject;

  const nextCards = Array.isArray(updates.cards) ? updates.cards : existing.cards;
  if (!nextCards.length) {
    throw new Error('At least one valid question/answer row is required.');
  }

  const updateMetaStmt = db.prepare('UPDATE quiz_decks SET title = ?, subject = ? WHERE id = ?');
  const deleteCardsStmt = db.prepare('DELETE FROM quiz_cards WHERE deck_id = ?');
  const insertCard = db.prepare(
    'INSERT INTO quiz_cards (id, deck_id, question, answer, section, position, options_json, correct_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );

  db.exec('BEGIN');
  try {
    updateMetaStmt.run(nextTitle, nextSubject, deckId);
    deleteCardsStmt.run(deckId);
    nextCards.forEach((c, idx) => {
      const q = String(c.question || '').trim();
      const rawA = String(c.answer || '').trim();
      const sec = String(c.section || '').trim() || 'General';
      const opts = Array.isArray(c.options)
        ? c.options.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const hasOpts = opts.length >= 2;
      const correctIdx = hasOpts ? resolveStoredCorrectIndex(opts, rawA, c.correctIndex) ?? 0 : null;
      const a = hasOpts && correctIdx !== null && opts[correctIdx] ? opts[correctIdx] : rawA;
      const optionsJson = hasOpts ? JSON.stringify(opts) : null;
      if (q && a) {
        insertCard.run(makeId('card'), deckId, q, a, sec, idx, optionsJson, correctIdx);
      }
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getDeckById(deckId);
}

export function deleteDeck(deckId: string): boolean {
  const db = getQuizDb();
  const res = db.prepare('DELETE FROM quiz_decks WHERE id = ?').run(deckId);
  return Number(res.changes || 0) > 0;
}
