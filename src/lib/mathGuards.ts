/**
 * Pure string/regex guards distinguishing currency amounts from inline LaTeX math.
 * Kept free of KaTeX/DOM dependencies so server-side ESM routes can import safely.
 */

/**
 * Currency vs Math Guard:
 * Returns true if a single-dollar match like "$100" or "$50 to $60" is likely money rather than LaTeX math.
 */
export function isLikelyCurrency(text: string): boolean {
  const trimmed = text.trim();
  // Simple numeric prices: $10, $19.99, $1,000, $5m, $20k
  if (/^\$?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:m|k|bn|billion|million|trillion|usd|aud|gbp|cad|eur)?$/i.test(trimmed)) {
    return true;
  }
  // Price ranges: "$10 - $20", "$50 to $100"
  if (/^\$?\d+(?:\.\d+)?\s*(?:-|to)\s*\$?\d+(?:\.\d+)?$/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Checks whether an inline $...$ expression is genuine LaTeX math.
 */
export function isValidInlineMath(expr: string): boolean {
  const inner = expr.trim();
  if (!inner || inner.length > 500) return false;
  if (inner.includes('\n')) return false;
  // If it's just pure numbers/currency words
  if (/^\d+(?:,\d{3})*(?:\.\d+)?\s*(?:m|k|bn|billion|million)?$/i.test(inner)) return false;
  // LaTeX indicator characters or commands
  if (
    /\\(?:[a-zA-Z]+|[,\s!#%&_{}])/i.test(inner) || // has backslash command
    /[=<>±×÷·√∫∑∏∂∇≈≠≤≥∞∈∉⊂⊆∪∩∧∨¬⇒→⇔↔]/.test(inner) || // math symbol
    /^[a-zA-Z_]\w*\s*(?:[+\-*/^=<>~]|\([a-zA-Z0-9_,.\s]*\))/.test(inner) || // algebraic expr like "x + y", "f(x)"
    /\^[0-9a-zA-Z{]/.test(inner) || // superscript like x^2
    /_[0-9a-zA-Z{]/.test(inner) || // subscript like x_1
    /\{.*\}/.test(inner) // braces like \frac{a}{b}
  ) {
    return true;
  }
  // Single variable like $x$ or $T_0$
  if (/^[a-zA-Z]$/.test(inner)) return true;
  // Common math formulas without backslash: "a^2 + b^2 = c^2", "E = mc^2", "y = mx + b"
  if (/^[a-zA-Z0-9\s()+\-*/^=.,]+$/.test(inner) && /[+\-*/^=]/.test(inner)) return true;
  return false;
}
