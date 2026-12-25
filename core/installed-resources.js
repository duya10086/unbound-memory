import { compareVersions } from './semver.js';

const RESOURCE_TYPES = new Set(['preset', 'character', 'worldbook']);
const HASH_PATTERN = /^[a-f0-9]{64}$/i;

export function normalizeInstalledResources(value, limit = 2000) {
    if (!Array.isArray(value)) return [];
    return value.slice(-limit).filter(item => item && typeof item === 'object' && !Array.isArray(item))
        .filter(item => typeof item.resourceId === 'string' && item.resourceId.length > 0 && item.resourceId.length <= 160
            && RESOURCE_TYPES.has(item.type)
            && typeof item.localName === 'string' && item.localName.trim().length > 0 && item.localName.length <= 255
            && typeof item.version === 'string' && compareVersions(item.version, item.version) === 0)
        .map(item => ({
            resourceId: item.resourceId,
            type: item.type,
            resourceName: String(item.resourceName ?? item.localName).slice(0, 160),
            repository: typeof item.repository === 'string' ? item.repository.slice(0, 200) : null,
            localName: item.localName,
            apiId: item.apiId == null ? null : String(item.apiId).slice(0, 80),
            version: item.version,
            sha256: typeof item.sha256 === 'string' && HASH_PATTERN.test(item.sha256) ? item.sha256.toLowerCase() : null,
            installedAt: typeof item.installedAt === 'string' ? item.installedAt.slice(0, 80) : '',
        }));
}

export function recordInstalledResource(existing, entry) {
    const current = normalizeInstalledResources(existing);
    const normalized = normalizeInstalledResources([entry]);
    if (normalized.length !== 1) throw new Error('已安装资源记录无效。');
    const next = normalized[0];
    const key = item => [item.repository ?? '', item.resourceId, item.type, item.localName.toLocaleLowerCase(), item.apiId ?? ''].join('\u0000');
    const merged = current.filter(item => key(item) !== key(next));
    merged.push(next);
    return merged.slice(-2000);
}

export function findInstalledResource(installed, { type, localName, apiId = null } = {}) {
    const target = String(localName ?? '').replace(/\.png$/i, '').toLocaleLowerCase();
    const candidates = normalizeInstalledResources(installed).filter(item =>
        item.type === type
        && item.localName.replace(/\.png$/i, '').toLocaleLowerCase() === target
        && (type !== 'preset' || !apiId || item.apiId === apiId));
    return candidates.sort((a, b) => String(b.installedAt).localeCompare(String(a.installedAt)))[0] ?? null;
}

export function findResourceUpdate(installedRecord, installed, catalogResources) {
    if (!installedRecord) return null;
    const remote = (Array.isArray(catalogResources) ? catalogResources : []).find(item =>
        item?.id === installedRecord.resourceId
        && item?.type === installedRecord.type
        && (!installedRecord.repository || (item._repository || item.repository) === installedRecord.repository));
    if (!remote || typeof remote.version !== 'string') return null;
    const comparison = compareVersions(remote.version, installedRecord.version);
    if (comparison !== 1) return null;
    const alreadyImported = normalizeInstalledResources(installed).some(item =>
        item.resourceId === installedRecord.resourceId
        && item.type === installedRecord.type
        && (!installedRecord.repository || item.repository === installedRecord.repository)
        && compareVersions(item.version, remote.version) >= 0);
    if (alreadyImported) return null;
    return remote;
}
