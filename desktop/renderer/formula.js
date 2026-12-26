// The simple formulas models write in LaTeX ($$\frac{a}{b}$$, \(x^2\)), as text one can read: a/b, x². Fractions, roots,
// sums, Greek letters, signs, high and low characters – no layout, and no library for it. What is not known here is not
// guessed: markup.js shows the formula as it was written. Pure functions with no DOM.

const table = (s) => new Map(s.trim().split(/\s+/).map((x, i, all) => [x, all[i + 1]]).filter((_, i) => i % 2 === 0));

const SIGNS = table(`alpha α beta β gamma γ delta δ epsilon ε varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π
  rho ρ sigma σ tau τ upsilon υ phi φ varphi φ chi χ psi ψ omega ω Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Upsilon Υ Phi Φ Psi Ψ Omega Ω
  cdot · times × div ÷ pm ± mp ∓ ast ∗ circ ∘ bullet • leq ≤ le ≤ geq ≥ ge ≥ neq ≠ ne ≠ lt < gt > approx ≈ equiv ≡ sim ∼ simeq ≃ cong ≅ propto ∝ ll ≪ gg ≫
  infty ∞ partial ∂ nabla ∇ in ∈ notin ∉ subset ⊂ subseteq ⊆ supset ⊃ supseteq ⊇ cup ∪ cap ∩ setminus ∖ emptyset ∅ varnothing ∅
  forall ∀ exists ∃ neg ¬ lnot ¬ land ∧ wedge ∧ lor ∨ vee ∨ oplus ⊕ otimes ⊗ to → rightarrow → leftarrow ← gets ← leftrightarrow ↔ Rightarrow ⇒ implies ⇒
  Leftarrow ⇐ Leftrightarrow ⇔ iff ⇔ mapsto ↦ ldots … dots … cdots ⋯ vdots ⋮ angle ∠ perp ⊥ top ⊤ parallel ∥ mid ∣ vert | lvert | rvert | Vert ‖
  langle ⟨ rangle ⟩ lfloor ⌊ rfloor ⌋ lceil ⌈ rceil ⌉ hbar ℏ ell ℓ prime ′ degree ° therefore ∴ because ∵`);
const LARGE = table('sum ∑ prod ∏ int ∫ oint ∮');
/** the names of functions: written as they are, apart from the letters beside them */
const NAMES = new Set('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln lg exp lim max min sup inf det dim ker gcd deg arg Pr'.split(' '));
const TEXT = /^(?:text|textbf|textit|textrm|mbox|operatorname)$/;
const FONT = /^(?:mathrm|mathbf|mathit|mathsf|mathtt|mathcal|boldsymbol|boxed)$/;
/** says how large or where something stands: nothing to write */
const LAYOUT = /^(?:displaystyle|textstyle|limits|nolimits|left|right|[bB]igg?[lrm]?)$/;
const DOUBLE = table('R ℝ N ℕ Z ℤ Q ℚ C ℂ P ℙ E 𝔼');
/** over one letter: x̂, x̄ */
const OVER = table('hat \u0302 widehat \u0302 bar \u0304 overline \u0304 tilde \u0303 vec \u20d7 dot \u0307');
const SPACES = new Map([[',', ' '], [';', ' '], [':', ' '], [' ', ' '], ['!', ''], ['quad', '  '], ['qquad', '  '], ['\\', '\n']]);
const HIGH = table(`0 ⁰ 1 ¹ 2 ² 3 ³ 4 ⁴ 5 ⁵ 6 ⁶ 7 ⁷ 8 ⁸ 9 ⁹ + ⁺ - ⁻ = ⁼ ( ⁽ ) ⁾ a ᵃ b ᵇ c ᶜ d ᵈ e ᵉ f ᶠ g ᵍ h ʰ i ⁱ j ʲ k ᵏ l ˡ m ᵐ n ⁿ o ᵒ p ᵖ r ʳ s ˢ t ᵗ u ᵘ v ᵛ w ʷ x ˣ y ʸ z ᶻ
  A ᴬ B ᴮ D ᴰ E ᴱ G ᴳ H ᴴ I ᴵ J ᴶ K ᴷ L ᴸ M ᴹ N ᴺ O ᴼ P ᴾ R ᴿ T ᵀ U ᵁ V ⱽ W ᵂ ⊤ ᵀ ∘ ° ° ° ′ ′ ' ′ * * β ᵝ γ ᵞ δ ᵟ θ ᶿ`);
const LOW = table('0 ₀ 1 ₁ 2 ₂ 3 ₃ 4 ₄ 5 ₅ 6 ₆ 7 ₇ 8 ₈ 9 ₉ + ₊ - ₋ = ₌ ( ₍ ) ₎ a ₐ e ₑ h ₕ i ᵢ j ⱼ k ₖ l ₗ m ₘ n ₙ o ₒ p ₚ r ᵣ s ₛ t ₜ u ᵤ v ᵥ x ₓ β ᵦ γ ᵧ ρ ᵨ φ ᵩ χ ᵪ');
const SCRIPTS = [...new Set([...HIGH.values(), ...LOW.values()])].filter((c) => !/[*°]/.test(c)).join('');

/** one number, letter or word with what stands high or low at it: nothing to put in brackets under a line or a root */
const ONE = new RegExp(`^[√∂∇Δδ]?(?:[\\d.]+|\\p{L}\\p{M}?|\\p{L}{3,}|∞)[${SCRIPTS}]*$`, 'u');
const one = (v) => (ONE.test(v) || (/^\([^()]*\)$/.test(v)) ? v : `(${v})`);
/** over a line: a product needs no brackets, a sum does */
const over = (v) => (/[\s+\-/=<>±∓·×÷]/.test(v.replace(/\([^()]*\)/g, '')) ? one(v) : v);

function script(high, v) {
  const map = high ? HIGH : LOW;
  const chars = [...v.replace(/\s+/g, '')];
  if (chars.length && chars.every((c) => map.has(c))) return chars.map((c) => map.get(c)).join('');
  return `${high ? '^' : '_'}${/^[\p{Lu}\p{Ll}\d]+$/u.test(v) ? v : `(${v})`}`;
}

const unknown = () => { throw new Error('not known'); };

/** A formula as text; undefined: something in it is not known here. */
export function mathText(tex) {
  const s = String(tex ?? '').trim();
  let i = 0;
  const skip = () => { while (/\s/.test(s[i] ?? '')) i++; };
  /** what goes with a command or with ^ and _: a group in braces, a command, one character */
  const given = () => {
    skip();
    if (i >= s.length || s[i] === '}') return unknown();
    if (s[i] === '\\') return command().v;
    if (s[i] !== '{') return s[i++];
    i++;
    return run('}').trim();
  };
  /** a command: what it stands for; `apart`: letters beside it do not run into it; `whole`: what stands high at it is about all of it */
  function command() {
    const m = /^\\([A-Za-z]+|[^A-Za-z])/.exec(s.slice(i)) ?? unknown();
    i += m[0].length;
    const c = m[1];
    if (SPACES.has(c)) return { v: SPACES.get(c), space: true };
    if (/^[{}%$#&_]$/.test(c)) return { v: c };
    if (c === '|') return { v: '‖' };
    if (SIGNS.has(c)) return { v: SIGNS.get(c) };
    if (LARGE.has(c)) return { v: LARGE.get(c), apart: 'name' };
    if (NAMES.has(c)) return { v: c, apart: 'name' };
    if (/^[dtc]?frac$/.test(c)) {
      const top = given();
      return { v: `${over(top)}/${one(given())}`, apart: 'fraction', whole: true };
    }
    if (c === 'sqrt') {
      const n = /^\s*\[([^[\]]*)\]/.exec(s.slice(i));
      if (n) i += n[0].length;
      const root = !n || n[1].trim() === '2' ? '√' : { 3: '∛', 4: '∜' }[n[1].trim()] ?? `${script(true, n[1].trim())}√`;
      return { v: `${root}${one(given())}`, whole: true };
    }
    if (TEXT.test(c)) {
      const t = /^\s*\{((?:[^{}\\]|\\[_%&#$])*)\}/.exec(s.slice(i)) ?? unknown();
      i += t[0].length;
      return { v: t[1].replace(/\\/g, ''), ...(c === 'operatorname' ? { apart: 'name' } : {}) };
    }
    if (FONT.test(c)) return { v: given() };
    if (c === 'mathbb') return { v: DOUBLE.get(given()) ?? unknown() };
    if (OVER.has(c)) {
      const v = given();
      return { v: /^.\p{M}?$/u.test(v) ? v + OVER.get(c) : unknown() };
    }
    if (LAYOUT.test(c)) {
      // (\left. is a bracket that is not there)
      if (/^(?:left|right|big)/i.test(c)) skip();
      if (/^(?:left|right)$/.test(c) && s[i] === '.') i++;
      return { v: '' };
    }
    return unknown();
  }
  function run(end) {
    let out = '';
    let apart;
    const put = ({ v, apart: next }) => {
      if (!v) return;
      // (1/(a/b) is not 1/a/b)
      if (next === 'fraction' && /[/÷]\s*$/.test(out)) v = `(${v})`;
      if ((next && /[\p{L}\d)]$/u.test(out)) || (apart && (apart === 'name' ? /^[\p{L}\d√∑∫]/u : /^[\p{L}\d(√∑∫]/u).test(v))) out += ' ';
      out += v;
      apart = next;
    };
    while (i < s.length) {
      const c = s[i];
      if (c === end) {
        i++;
        return out;
      }
      if (c === '^' || c === '_') {
        i++;
        out += script(c === '^', given());
      } else if (c === '\\') {
        const tight = !/\s$/.test(out);
        const p = command();
        if (p.whole && s[i] === '^') p.v = `(${p.v})`;
        // (the blank that ends a command's name is none of the formula's: 2\pi r – around a sign it is: a \cdot b)
        if (!p.apart && !p.space && /[A-Za-z]/.test(s[i - 1]) && (/^[\p{L}∂∇∀∃¬∞∅]$/u.test(p.v) ? /^\s+[\w\\]/.test(s.slice(i)) : tight)) skip();
        put(p);
      } else if (c === '{') put({ v: given() });
      else if (c === '}') unknown();
      else {
        i++;
        if (c !== '&') put({ v: /[~\s]/.test(c) ? ' ' : c });
      }
    }
    return end ? unknown() : out;
  }
  try {
    return run().replace(/ *\n */g, '\n').replace(/ {3,}/g, '  ').trim();
  } catch {
    return undefined;
  }
}

/** what no formula has beside its commands: a word, a name (my_fn, ID_1, x86), two characters high or low without braces, a pattern's [a-z], signs of code */
const CODE = /\p{L}{3,}|\p{L}{2}_|\p{L}\d|[_^](?:\p{L}{2}|\d\d)|\[\^?\w-\w\]|["`#@?]/u;

/**
 * Is what stands between two marks of a formula one? Money ("$5 and $10"), a shell's variables and a pattern
 * (`\(\d+\)`) are not: a formula has a command, something high or low, or is no more than letters, numbers and signs –
 * and no words beside what a command or an index names. When it can be something else it is none: a formula shown as it
 * was written is still read, code or an amount that lost a character is not.
 */
export function isMath(tex, mark) {
  // (longer than a simple one; begun or ended in the middle of something)
  if (tex.length > 2000 || /^\s*[_^]|(?<![_^\\])[-+*/=<>(,:;]\s*$/.test(tex)) return false;
  const bare = tex.replace(/\\(?:text\w*|mbox|operatorname|math\w+|begin|end)\s*\{[^{}]*\}|[_^]\s*\{[^{}]*\}|\\[A-Za-z]{2,}/g, ' ');
  if (CODE.test(bare)) return false;
  if (bare !== tex) return true;
  // nothing of LaTeX but a sign or two: \[1\] and \[x\] are a text's own brackets, "$5 - 10$" is money
  if (mark === '\\[' && !/[+=<>]/.test(tex)) return false;
  if (/[_^]/.test(tex)) return true;
  return /[A-Za-z]/.test(tex) && !/[A-Za-z]{2}/.test(tex) && !(mark[0] === '$' && /^\d[\d.,]*(?![\d.,A-Za-z])/.test(tex)) && /^[A-Za-z\d\s+\-*/=<>()[\].,!|:;'%]+$/.test(tex.replace(/\\[%,;]/g, ''));
}
