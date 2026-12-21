const PROMPT_KEYS = new Set([
    'system_prompt', 'systemPrompt', 'main_prompt', 'mainPrompt',
    'post_history_instructions', 'postHistoryInstructions',
    'prompt_prefix', 'prompt_suffix', 'promptPrefix', 'promptSuffix',
    'prompts', 'prompt_order', 'promptOrder',
]);

export function parsePresetText(text, filename = 'preset.json') {
    let raw;
    try { raw = JSON.parse(String(text)); }
    catch (error) { throw new Error(`预设不是有效 JSON：${error.message}`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('预设根节点必须是 JSON 对象。');

    const promptFields = [];
    const variables = [];
    const visited = new WeakSet();
    function walk(value, path = '$') {
        if (!value || typeof value !== 'object' || visited.has(value)) return;
        visited.add(value);
        for (const [key, child] of Object.entries(value)) {
            const childPath = `${path}.${key}`;
            if (PROMPT_KEYS.has(key)) promptFields.push({ key, path: childPath, kind: Array.isArray(child) ? 'array' : typeof child });
            if (/variable|macro|placeholder/i.test(key)) variables.push({ key, path: childPath, kind: Array.isArray(child) ? 'array' : typeof child });
            walk(child, childPath);
        }
    }
    walk(raw);
    const formatHints = [
        'prompts' in raw || 'prompt_order' in raw ? 'sillytavern-preset' : null,
        'temperature' in raw || 'top_p' in raw || 'max_length' in raw ? 'generation-settings' : null,
    ].filter(Boolean);
    return {
        filename: String(filename),
        name: String(raw.name ?? raw.preset_name ?? filename.replace(/\\.json$/i, '')),
        formatHints,
        promptFields,
        variables,
        raw,
        summary: {
            topLevelKeys: Object.keys(raw),
            promptFieldCount: promptFields.length,
            variableFieldCount: variables.length,
        },
    };
}
