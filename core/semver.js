function compareNumericStrings(left, right) {
    if (left.length !== right.length) return left.length > right.length ? 1 : -1;
    return left === right ? 0 : left > right ? 1 : -1;
}

function parseSemver(value) {
    const match = String(value ?? '').trim().match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/);
    if (!match) return null;
    const prerelease = match[4] == null ? null : match[4].split('.');
    if (prerelease?.some(part => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))) return null;
    return { core: match.slice(1, 4), prerelease };
}

export function compareVersions(left, right) {
    const a = parseSemver(left);
    const b = parseSemver(right);
    if (!a || !b) return null;
    for (let index = 0; index < 3; index += 1) {
        const compared = compareNumericStrings(a.core[index], b.core[index]);
        if (compared) return compared;
    }
    if (a.prerelease === null || b.prerelease === null) {
        if (a.prerelease === b.prerelease) return 0;
        return a.prerelease === null ? 1 : -1;
    }
    const length = Math.min(a.prerelease.length, b.prerelease.length);
    for (let index = 0; index < length; index += 1) {
        const x = a.prerelease[index], y = b.prerelease[index];
        const xNumeric = /^\d+$/.test(x), yNumeric = /^\d+$/.test(y);
        let compared;
        if (xNumeric && yNumeric) compared = compareNumericStrings(x, y);
        else if (xNumeric !== yNumeric) compared = xNumeric ? -1 : 1;
        else compared = x === y ? 0 : x > y ? 1 : -1;
        if (compared) return compared;
    }
    return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length > b.prerelease.length ? 1 : -1;
}
