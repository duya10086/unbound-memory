/**
 * Prevent asynchronous work created for one SillyTavern chat from touching
 * the metadata of a different chat after the user switches conversations.
 */
export function assertChatScope(getCurrentChatId, expectedChatId) {
    const currentChatId = typeof getCurrentChatId === 'function' ? getCurrentChatId() : null;
    if (!expectedChatId || currentChatId !== expectedChatId) {
        throw new Error('聊天已切换，拒绝跨会话元数据操作');
    }
    return currentChatId;
}
