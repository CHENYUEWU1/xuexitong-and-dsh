import json, re, sys, os
from sympy import symbols, diff, simplify, Integral, sin, cos, tan, sec, log, sqrt, atan, asin, acos, exp, Abs, sympify, Symbol
from sympy.parsing.latex import parse_latex

INFILE = sys.argv[1] if len(sys.argv) > 1 else 'math-input.json'
OUTFILE = sys.argv[2] if len(sys.argv) > 2 else 'math-output.json'

FUNCS = ['arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'ln', 'log', 'sqrt', 'abs', 'exp']

def normalize_latex(s):
    s = s.strip()
    # remove latex spacing and sizing commands
    s = re.sub(r'\\left\s*|\\right\s*', '', s)
    s = re.sub(r'\\[,;!:]|\\quad|\\qquad', '', s)
    s = s.replace('\\cdot', '*').replace('\\times', '*')
    # add backslash to function names commonly missing it in source
    for fn in FUNCS:
        s = re.sub(r'(?<!\\)\b' + fn + r'(?=[\s\(a-zA-Z^])', r'\\' + fn + ' ', s)
    # normalize multiple spaces
    s = re.sub(r'\s+', ' ', s).strip()
    # remove trailing punctuation
    s = s.strip().rstrip('.,;:')
    return s

def clean_formula(s):
    # remove parentheses that are purely Chinese conditions, e.g. (k为常数)
    s = re.sub(r'\([^)]*[\u4e00-\u9fff][^)]*\)', '', s)
    # strip Chinese text and Chinese punctuation
    s = re.sub(r'[\u4e00-\u9fff，。；：、！？]+', '', s)
    # remove after comma+parenthesis condition e.g. ,(a>0,a≠0) or , (C≠0)
    s = re.split(r',\s*\(', s, 1)[0]
    s = s.strip().strip(',，')
    # strip "该公式正确/错误" partially via Chinese removal above; trim trailing weird Unicode left
    s = s.strip('“”"\'')
    return s

def split_eq(s):
    if '=' in s:
        a, b = s.split('=', 1)
        return a.strip(), b.strip()
    return None

def parse_side(s):
    s = normalize_latex(s)
    return parse_latex(s)

def is_zero(expr):
    try:
        if expr == 0:
            return True
        z = simplify(expr)
        if z == 0:
            return True
        # try trigsimp via simplify result
        return False
    except Exception:
        return None

def check_formula(raw):
    cond = ' '.join(re.findall(r'\(([^()]*)\)', raw))
    s = clean_formula(raw)
    if '=' not in s:
        return None, 'no equals: ' + s[:80]
    lhs_s, rhs_s = split_eq(s)
    # derivative notation on lhs: handle common forms
    deriv = False
    m = re.match(r'^\\?frac\s*\{d\}\s*\{d\s*([a-zA-Z])\}\s*(.*)$', lhs_s)
    if m:
        var = m.group(1); lhs_inner = m.group(2); deriv = True
    else:
        m2 = re.match(r'^\((.*)\)\s*\'\s*$', lhs_s)
        if m2:
            lhs_inner = m2.group(1); deriv = True; var = 'x'
        else:
            lhs_inner = lhs_s; var = 'x'
    try:
        if deriv:
            inner = parse_side(lhs_inner)
            rhs = parse_side(rhs_s)
            lhs_val = diff(inner, Symbol(var))
            z = is_zero(lhs_val - rhs)
            return (True if z else (False if z is False else None)), f'deriv check: diff({lhs_inner}) - ({rhs_s})'
        lhs = parse_side(lhs_s)
        rhs = parse_side(rhs_s)
        if isinstance(lhs, Integral):
            v = list(lhs.variables)[0]
            z = is_zero(diff(rhs, v) - lhs.function)
            ok = True if z else (False if z is False else None)
            # 条件/定义域判定：公式题会把条件也作为正误的一部分
            rawlow = raw.replace(' ', '')
            if ok is True:
                # ∫1/x dx 写成 lnx 而不是 ln|x|，且没有 x>0 条件：判错
                if ('\\frac{1}{x}' in rawlow or '1/x' in rawlow) and 'ln' in rawlow and '|' not in rawlow and 'x>0' not in cond.replace(' ', ''):
                    ok = False
                # ∫a^x dx = a^x/ln a，条件必须是 a>0 且 a≠1
                if ('ln' in rawlow and 'a^{x}' in rawlow) or ('ln' in rawlow and 'a^x' in rawlow):
                    cc = cond.replace(' ', '')
                    if cc and ('a≠1' not in cc and 'a>1' not in cc):
                        ok = False
            return ok, f'integral check diff(({rhs_s})) - ({lhs.function}); cond=[{cond}]'
        z = is_zero(lhs - rhs)
        return (True if z else (False if z is False else None)), f'eq check ({lhs_s})-({rhs_s})'
    except Exception as e:
        return None, 'parse error: ' + str(e)[:160]

def main():
    items = json.load(open(INFILE, encoding='utf-8'))
    out = []
    for it in items:
        i = it.get('i')
        formulas = it.get('formulas') or []
        text = it.get('text') or ''
        alltext = text + ' ' + ' '.join(formulas)
        claim_wrong = ('该公式错误' in alltext) or ('公式错误' in alltext) or ('该公式不正确' in alltext)
        claim_correct = ('该公式正确' in alltext) or ('公式正确' in alltext) or ('正确' in text and not claim_wrong)
        # decide truth from formulas (if multiple, all must agree with claimed statement?)
        results = []
        for f in formulas:
            ok, detail = check_formula(f)
            results.append({'ok': ok, 'detail': detail, 'formula': f})
        oks = [r['ok'] for r in results if r['ok'] is not None]
        if not oks:
            out.append({'i': i, 'correct': None, 'answer': None, 'details': results})
            continue
        # if multiple formulas, use first valid unless all need same
        formula_ok = oks[0]
        # statement truth: if says "correct", statement true iff formula_ok; if says "wrong", true iff not formula_ok
        statement_true = (not formula_ok) if claim_wrong else formula_ok
        # options are A 对 / B 错 for judge questions
        ans = 'A' if statement_true else 'B'
        out.append({'i': i, 'correct': formula_ok, 'statement_true': statement_true, 'answer': ans, 'details': results, 'claim_wrong': claim_wrong})
    json.dump(out, open(OUTFILE, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    for o in out:
        print(o.get('i'), o.get('answer'), 'ok=', o.get('correct'), '|', (o.get('details') or [{}])[0].get('detail', '')[:100])

if __name__ == '__main__':
    main()
