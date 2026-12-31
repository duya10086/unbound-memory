export function buildSceneQuery(chat, { recentCount = 8, extraTerms = [] } = {}) {
    const recent = Array.isArray(chat) ? chat.slice(-recentCount) : [];
    const fragments = recent.filter(message => !['system', 'developer'].includes(message?.role)).map(message => {
        if (typeof message?.content === 'string') return message.content;
        if (Array.isArray(message?.content)) return message.content.map(part => part?.text ?? '').join(' ');
        return '';
    });
    return [...fragments, ...(Array.isArray(extraTerms) ? extraTerms : [])]
        .map(value => String(value ?? '').trim())
        .filter(Boolean)
        .join('\n')
        .slice(-6000);
}

export function selectPreloadItems(searchResult, { maxMemories = 8, maxMessages = 4 } = {}) {
    return {
        memories: (searchResult?.memories ?? []).slice(0, maxMemories),
        messages: (searchResult?.messages ?? []).slice(0, maxMessages),
    };
}
