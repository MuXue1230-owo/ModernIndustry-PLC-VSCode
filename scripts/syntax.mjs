const words = (list, scope) => ({
    match: '(?i)\\b(?:' + [...new Set(list)].sort((a, b) => b.length - a.length)
        .map(x => x.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('|') + ')\\b',
    name: scope
});
const doubleQuote = { begin: '"', end: '"', name: 'string.quoted.double', patterns: [{ match: '\\\\.', name: 'constant.character.escape' }] };
const number = { match: '(?i)(?<![\\w.])(?:0x[0-9a-f]+|0b[01]+|[0-9]+(?:\\.[0-9]*)?(?:e[+-]?[0-9]+)?)(?:ms|s|m|f|u|ul)?\\b', name: 'constant.numeric' };
const meta = { match: '^\\s*#(?:!MI-PLC|@\\w+)\\b', name: 'keyword.control.directive' };

export function grammar(id, isa) {
    const base = { name: id, scopeName: 'source.' + id };
    if (id === 'mi-c') return { ...base, patterns: [
        meta,
        { begin: '^\\s*#\\s*include\\b', end: '$', name: 'keyword.control.directive.include',
            patterns: [doubleQuote, { begin: '<', end: '>', name: 'string.quoted.other' }] },
        { match: '\\bmi_[a-zA-Z0-9_]+(?=\\s*\\()', name: 'support.function.control' },
        words(['MI_SCAN','MI_RETAIN','mi_timer','mi_edge','mi_pid_state'], 'storage.type'),
        { include: 'source.c' },
    ] };
    if (id.endsWith('asm')) return { ...base, patterns: [
        { match: ';.*$', name: 'comment.line.semicolon' }, doubleQuote, meta,
        { match: '^\\s*[\\p{L}_.$][\\p{L}\\p{N}_.$]*(?=:)', name: 'entity.name.function.label' },
        { match: '^\\s*\\.[A-Za-z]+\\b', name: 'keyword.control.directive' },
        words(isa[id.includes('risc') ? 'risc' : 'cisc'].flatMap(x =>
            [x.name, x.name.replace(/\.(?:[MRAI][8W]|S|L)$/, '')]), 'keyword.control.instruction'),
        { match: '(?i)\\b(?:R(?:1[0-5]|[0-9])|E?[ABCD]X|[ABCD][LH]|E?(?:SP|BP|SI|DI)|LR|PC|CPSR)\\b', name: 'variable.language.register' },
        { match: '\\.[A-Z]+\\b', name: 'storage.modifier' }, number,
    ] };
    return { ...base, patterns: [
        meta, { match: '#(?!@|!).*$', name: 'comment.line.number-sign' }, doubleQuote, number,
        words('SCAN STEP TRANS INITIAL IF THEN ELSE ELSIF END_IF END_FOR WHILE END_WHILE DO FOR TO BY RETURN EXIT REPEAT UNTIL END_REPEAT CASE END_CASE OF FUNCTION END_FUNCTION FUNCTION_BLOCK END_FUNCTION_BLOCK TASK END_TASK VAR END_VAR VAR_INPUT VAR_OUTPUT RETAIN TRUE FALSE START STOP SIGNAL VALVE'.split(' '), 'keyword.control'),
        words(['如果','则','否则','启动','停止','并且','或者'], 'keyword.control'),
        words('BOOL INT REAL ID ORDER_HANDLE ADDRESS INDEX COUNTER ARRAY'.split(' '), 'storage.type'),
        words('TON TOF TP CTU CTD CTUD R_TRIG F_TRIG SR RS PID ALARM RAMP AVG CALL MIN MAX LIMIT ABS SQRT ROUND SEL MUX SCALE'.split(' '), 'support.function'),
        words('AND OR XOR NOT MOD'.split(' '), 'keyword.operator.logical'),
        { match: '\\.[\\p{L}_][\\p{L}\\p{N}_]*', name: 'variable.other.property' },
        { match: ':=|->|>=?|<=?|<>|!=|[=+*/%&|-]', name: 'keyword.operator' },
        { match: '[\\[\\]{}()]', name: 'punctuation.section' },
    ] };
}
