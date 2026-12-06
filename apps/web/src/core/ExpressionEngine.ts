import type { TimelineBuffer } from '@/core/TimelineBuffer';

type TokenType = 'num' | 'ident' | 'op' | 'lparen' | 'rparen' | 'lbracket' | 'rbracket' | 'comma';

interface Token {
  type: TokenType;
  value: string;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = input.trim();
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const start = i;
      while (i < s.length && /[0-9.]/.test(s[i])) i++;
      tokens.push({ type: 'num', value: s.slice(start, i) });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < s.length && /[a-zA-Z0-9_]/.test(s[i])) i++;
      tokens.push({ type: 'ident', value: s.slice(start, i) });
      continue;
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen', value: ch });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ch });
      i++;
      continue;
    }
    if (ch === '[') {
      tokens.push({ type: 'lbracket', value: ch });
      i++;
      continue;
    }
    if (ch === ']') {
      tokens.push({ type: 'rbracket', value: ch });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ch });
      i++;
      continue;
    }
    throw new Error(`无法识别的字符: '${ch}'`);
  }
  return tokens;
}

class ExprParser {
  private readonly tokens: Token[];
  private readonly buf: TimelineBuffer;
  private readonly n: number;
  private pos = 0;

  constructor(tokens: Token[], buf: TimelineBuffer) {
    this.tokens = tokens;
    this.buf = buf;
    this.n = buf.numFrames;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(expected?: TokenType): Token {
    const t = this.tokens[this.pos];
    if (!t) throw new Error('表达式意外结束');
    if (expected && t.type !== expected) {
      throw new Error(`语法错误：期望 ${expected}，实际得到 '${t.value}'`);
    }
    this.pos++;
    return t;
  }

  public parse(): Float32Array {
    const out = this.parseAddSub();
    if (this.pos < this.tokens.length) {
      throw new Error(`多余的符号: '${this.tokens[this.pos].value}'`);
    }
    return out;
  }

  private parseAddSub(): Float32Array {
    let left = this.parseMulDiv();
    while (this.peek()?.type === 'op' && (this.peek()!.value === '+' || this.peek()!.value === '-')) {
      const op = this.consume('op').value;
      const right = this.parseMulDiv();
      const out = new Float32Array(this.n);
      if (op === '+') {
        for (let i = 0; i < this.n; i++) out[i] = left[i] + right[i];
      } else {
        for (let i = 0; i < this.n; i++) out[i] = left[i] - right[i];
      }
      left = out;
    }
    return left;
  }

  private parseMulDiv(): Float32Array {
    let left = this.parsePower();
    while (this.peek()?.type === 'op' && (this.peek()!.value === '*' || this.peek()!.value === '/')) {
      const op = this.consume('op').value;
      const right = this.parsePower();
      const out = new Float32Array(this.n);
      if (op === '*') {
        for (let i = 0; i < this.n; i++) out[i] = left[i] * right[i];
      } else {
        for (let i = 0; i < this.n; i++) out[i] = Math.abs(right[i]) > 1e-8 ? left[i] / right[i] : 0;
      }
      left = out;
    }
    return left;
  }

  private parsePower(): Float32Array {
    let base = this.parseUnary();
    while (this.peek()?.type === 'op' && this.peek()!.value === '^') {
      this.consume('op');
      const exp = this.parseUnary();
      const out = new Float32Array(this.n);
      for (let i = 0; i < this.n; i++) out[i] = Math.pow(base[i], exp[i]);
      base = out;
    }
    return base;
  }

  private parseUnary(): Float32Array {
    if (this.peek()?.type === 'op' && this.peek()!.value === '-') {
      this.consume('op');
      const v = this.parseUnary();
      const out = new Float32Array(this.n);
      for (let i = 0; i < this.n; i++) out[i] = -v[i];
      return out;
    }
    if (this.peek()?.type === 'op' && this.peek()!.value === '+') {
      this.consume('op');
      return this.parseUnary();
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Float32Array {
    const tok = this.peek();
    if (!tok) throw new Error('表达式为空或不完整');

    if (tok.type === 'num') {
      this.consume('num');
      const val = Number.parseFloat(tok.value);
      if (!Number.isFinite(val)) throw new Error(`无效数字: ${tok.value}`);
      const out = new Float32Array(this.n);
      out.fill(val);
      return out;
    }

    if (tok.type === 'lparen') {
      this.consume('lparen');
      const inner = this.parseAddSub();
      this.consume('rparen');
      return inner;
    }

    if (tok.type === 'ident') {
      const name = this.consume('ident').value.toLowerCase();

      // Indexed channel: obs[i], act[i], err[i]
      if (this.peek()?.type === 'lbracket') {
        this.consume('lbracket');
        const idxTok = this.consume('num');
        this.consume('rbracket');
        const jIdx = Number.parseInt(idxTok.value, 10);
        if (Number.isNaN(jIdx) || jIdx < 0 || jIdx >= this.buf.numJoints) {
          throw new Error(`关节索引越界: ${name}[${idxTok.value}] (有效 0..${this.buf.numJoints - 1})`);
        }
        if (name === 'obs' || name === 'state') {
          return this.buf.getObsChannel(jIdx);
        }
        if (name === 'act' || name === 'action') {
          return this.buf.getActionChannel(jIdx);
        }
        if (name === 'err') {
          const obs = this.buf.getObsChannel(jIdx);
          const act = this.buf.getActionChannel(jIdx);
          const out = new Float32Array(this.n);
          for (let i = 0; i < this.n; i++) out[i] = act[i] - obs[i];
          return out;
        }
        throw new Error(`未知通道变量: ${name}（支持 obs[], act[], err[]）`);
      }

      // Function calls: abs(), sqrt(), sin(), cos(), vel(), max(a,b), min(a,b)
      if (this.peek()?.type === 'lparen') {
        this.consume('lparen');
        const args: Float32Array[] = [];
        if (this.peek()?.type !== 'rparen') {
          args.push(this.parseAddSub());
          while (this.peek()?.type === 'comma') {
            this.consume('comma');
            args.push(this.parseAddSub());
          }
        }
        this.consume('rparen');
        return this.evalFunction(name, args);
      }

      // Timestamp vector `t`
      if (name === 't' || name === 'time') {
        const ts = this.buf.getTimestamps();
        const out = new Float32Array(this.n);
        for (let i = 0; i < this.n; i++) out[i] = ts[i];
        return out;
      }

      throw new Error(`未知标识符: ${name}`);
    }

    throw new Error(`意外符号: '${tok.value}'`);
  }

  private evalFunction(name: string, args: Float32Array[]): Float32Array {
    const out = new Float32Array(this.n);
    if (name === 'abs' && args.length === 1) {
      const a = args[0];
      for (let i = 0; i < this.n; i++) out[i] = Math.abs(a[i]);
      return out;
    }
    if (name === 'sqrt' && args.length === 1) {
      const a = args[0];
      for (let i = 0; i < this.n; i++) out[i] = Math.sqrt(Math.max(a[i], 0));
      return out;
    }
    if (name === 'sin' && args.length === 1) {
      const a = args[0];
      for (let i = 0; i < this.n; i++) out[i] = Math.sin(a[i]);
      return out;
    }
    if (name === 'cos' && args.length === 1) {
      const a = args[0];
      for (let i = 0; i < this.n; i++) out[i] = Math.cos(a[i]);
      return out;
    }
    if (name === 'vel' && args.length === 1) {
      // First derivative dq/dt in rad/s
      const a = args[0];
      const ts = this.buf.getTimestamps();
      out[0] = 0;
      for (let i = 1; i < this.n; i++) {
        const dt = Math.max(ts[i] - ts[i - 1], 1e-4);
        out[i] = (a[i] - a[i - 1]) / dt;
      }
      return out;
    }
    if (name === 'max' && args.length === 2) {
      const [a, b] = args;
      for (let i = 0; i < this.n; i++) out[i] = Math.max(a[i], b[i]);
      return out;
    }
    if (name === 'min' && args.length === 2) {
      const [a, b] = args;
      for (let i = 0; i < this.n; i++) out[i] = Math.min(a[i], b[i]);
      return out;
    }
    throw new Error(`不支持的函数或参数数量错误: ${name}(${args.length})`);
  }
}

/**
 * Safely evaluates a Foxglove-style math expression (zero eval()) over SoA channels.
 * Supported: obs[i], act[i], err[i], t, + - * / ^, abs(), sqrt(), sin(), cos(), vel(), max(), min().
 */
export function evaluatePlotExpression(expression: string, buffer: TimelineBuffer): Float32Array {
  const tokens = tokenize(expression);
  if (tokens.length === 0) {
    throw new Error('请输入表达式');
  }
  const parser = new ExprParser(tokens, buffer);
  return parser.parse();
}
