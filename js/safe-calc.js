/**
 * safe-calc.js — Evaluador matemático seguro mediante parser recursivo descendente.
 * Reemplaza completamente Function()/eval() en [[CALC: ...]] para evitar ejecución arbitraria de JS.
 */

const CONSTANTS = Object.freeze({
  pi: Math.PI,
  e: Math.E,
  ln2: Math.LN2,
  ln10: Math.LN10,
  sqrt2: Math.SQRT2
});

const FUNCTIONS = Object.freeze({
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  trunc: Math.trunc,
  sign: Math.sign,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  pow: Math.pow,
  min: Math.min,
  max: Math.max,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  log: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  exp: Math.exp
});

function tokenize(expr) {
  const src = String(expr || '').trim();
  if (!src) throw new Error('Expresión matemática vacía');
  if (src.length > 500) throw new Error('Expresión demasiado larga (máx. 500 caracteres)');

  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < src.length && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i;
      while (i < src.length && ((src[i] >= '0' && src[i] <= '9') || src[i] === '.')) i++;
      if (i < src.length && (src[i] === 'e' || src[i] === 'E')) {
        i++;
        if (i < src.length && (src[i] === '+' || src[i] === '-')) i++;
        const expStart = i;
        while (i < src.length && src[i] >= '0' && src[i] <= '9') i++;
        if (i === expStart) throw new Error('Notación científica inválida');
      }
      const num = Number(src.slice(start, i));
      if (!Number.isFinite(num)) throw new Error('Número inválido');
      tokens.push({ type: 'num', value: num });
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      while (i < src.length && /[a-zA-Z0-9_.]/.test(src[i])) i++;
      let ident = src.slice(start, i);
      if (ident.startsWith('Math.')) ident = ident.slice(5);
      if (ident.includes('.')) throw new Error(`Identificador no permitido: "${src.slice(start, i)}"`);
      tokens.push({ type: 'ident', value: ident.toLowerCase() });
      continue;
    }
    if (ch === '*' && src[i + 1] === '*') {
      tokens.push({ type: 'op', value: '^' });
      i += 2;
      continue;
    }
    if ('+-*/%^(),'.includes(ch)) {
      tokens.push({ type: ch === '(' || ch === ')' || ch === ',' ? ch : 'op', value: ch });
      i++;
      continue;
    }
    throw new Error(`Carácter no permitido en expresión matemática: "${ch}"`);
  }
  return tokens;
}

export function safeEvalMath(expression) {
  const tokens = tokenize(expression);
  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++];

  function parseExpression() {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) throw new Error('División por cero');
      if (op === '*') left *= right;
      else if (op === '/') left /= right;
      else left %= right;
    }
    return left;
  }

  function parsePower() {
    let base = parseUnary();
    if (peek()?.type === 'op' && peek().value === '^') {
      consume();
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    if (++depth > 40) throw new Error('Expresión demasiado anidada');
    try {
      const tok = peek();
      if (!tok) throw new Error('Fin inesperado de la expresión');

      if (tok.type === 'num') {
        consume();
        return tok.value;
      }

      if (tok.type === '(') {
        consume();
        const val = parseExpression();
        if (peek()?.type !== ')') throw new Error('Falta paréntesis de cierre ")"');
        consume();
        return val;
      }

      if (tok.type === 'ident') {
        consume();
        if (peek()?.type === '(') {
          const fn = FUNCTIONS[tok.value];
          if (!fn) throw new Error(`Función matemática no permitida: "${tok.value}"`);
          consume(); // '('
          const args = [];
          if (peek()?.type !== ')') {
            args.push(parseExpression());
            while (peek()?.type === ',') {
              consume();
              args.push(parseExpression());
            }
          }
          if (peek()?.type !== ')') throw new Error(`Falta ")" en llamada a ${tok.value}`);
          consume();
          const res = fn(...args);
          if (!Number.isFinite(res)) throw new Error(`Resultado no finito en ${tok.value}`);
          return res;
        }
        if (Object.prototype.hasOwnProperty.call(CONSTANTS, tok.value)) {
          return CONSTANTS[tok.value];
        }
        throw new Error(`Identificador no permitido: "${tok.value}"`);
      }

      throw new Error(`Token inesperado: "${tok.value}"`);
    } finally {
      depth--;
    }
  }

  const result = parseExpression();
  if (pos < tokens.length) {
    throw new Error(`Símbolo inesperado: "${tokens[pos].value}"`);
  }
  if (!Number.isFinite(result)) {
    throw new Error('Resultado matemático no finito');
  }
  return result;
}
