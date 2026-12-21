import { fetchLibraryCatalog, downloadLibraryResource } from '../resources/github-library.js';

const DEFAULT_REPOSITORY = 'https://github.com/duya10086/u-assets-7f3c2';
const DEFAULT_BRANCH = 'main';

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename || 'resource';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function resourceGroup(resource) {
    return String(resource.path).startsWith('official/') ? '正式资源' : '个人修改';
}

function safeFilename(resource) {
    const leaf = String(resource.path).split('/').pop() || resource.id;
    return leaf.replace(/[\\\\/:*?"<>|]/g, '_');
}

export function mountLibraryCenter(container, { repository = DEFAULT_REPOSITORY, branch = DEFAULT_BRANCH } = {}) {
    if (!container) throw new Error('资源中心容器不存在。');
    container.replaceChildren();

    const header = element('div', 'ubt-library-header');
    const heading = element('div', 'ubt-library-heading');
    heading.append(element('h3', '', 'GitHub 资源中心'));
    heading.append(element('p', 'ubt-library-subtitle', '公开资源库 · 正式资源与个人修改版分开管理'));
    const refresh = element('button', 'ubt-library-refresh', '刷新清单');
    refresh.type = 'button';
    header.append(heading, refresh);

    const toolbar = element('div', 'ubt-library-toolbar');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = '搜索名称、描述或标签';
    search.setAttribute('aria-label', '搜索资源');
    const typeFilter = document.createElement('select');
    typeFilter.setAttribute('aria-label', '资源类型');
    for (const [value, label] of [['all', '全部类型'], ['preset', '预设'], ['character', '角色卡']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        typeFilter.append(option);
    }
    toolbar.append(search, typeFilter);

    const status = element('div', 'ubt-library-status', '正在连接资源库……');
    status.setAttribute('aria-live', 'polite');
    const list = element('div', 'ubt-library-list');
    const footer = element('p', 'ubt-library-footnote', '资源下载为本地文件，不会自动覆盖酒馆中的现有预设或角色卡。安装/导入将通过酒馆原生接口单独接入。');

    container.append(header, toolbar, status, list, footer);

    let resources = [];
    let loading = false;

    function render() {
        const query = search.value.trim().toLocaleLowerCase();
        const type = typeFilter.value;
        const filtered = resources.filter(item => {
            if (type !== 'all' && item.type !== type) return false;
            const haystack = [item.name, item.description, item.id, item.path, ...(item.tags ?? [])].join(' ').toLocaleLowerCase();
            return !query || haystack.includes(query);
        });
        list.replaceChildren();
        if (!filtered.length) {
            list.append(element('div', 'ubt-library-empty', resources.length ? '没有符合条件的资源。' : '资源清单目前为空。'));
            return;
        }
        for (const resource of filtered) {
            const card = element('article', 'ubt-resource-card');
            const top = element('div', 'ubt-resource-card-top');
            const title = element('strong', 'ubt-resource-name', resource.name);
            const kind = element('span', 'ubt-resource-kind', resource.type === 'preset' ? '预设' : '角色卡');
            top.append(title, kind);
            const description = element('p', 'ubt-resource-description', resource.description || '暂无描述');
            const meta = element('div', 'ubt-resource-meta');
            meta.append(
                element('span', 'ubt-resource-version', 'v' + resource.version),
                element('span', 'ubt-resource-origin', resourceGroup(resource)),
                element('span', 'ubt-resource-format', resource.format || '未知格式'),
            );
            const actions = element('div', 'ubt-resource-actions');
            const download = element('button', 'ubt-resource-download', '下载文件');
            download.type = 'button';
            download.addEventListener('click', async () => {
                download.disabled = true;
                const previous = download.textContent;
                download.textContent = '下载中…';
                try {
                    const response = await downloadLibraryResource(repository, resource, { branch });
                    const blob = await response.blob();
                    triggerDownload(blob, safeFilename(resource));
                    status.textContent = '已下载：' + resource.name;
                } catch (error) {
                    status.textContent = '下载失败：' + error.message;
                } finally {
                    download.disabled = false;
                    download.textContent = previous;
                }
            });
            actions.append(download);
            card.append(top, description, meta, actions);
            list.append(card);
        }
    }

    async function load() {
        if (loading) return;
        loading = true;
        refresh.disabled = true;
        status.textContent = '正在读取 GitHub 资源清单……';
        try {
            const result = await fetchLibraryCatalog(repository, { branch });
            resources = result.catalog.resources;
            status.textContent = '已连接 ' + result.repository.fullName + ' · ' + resources.length + ' 项资源';
            render();
        } catch (error) {
            resources = [];
            list.replaceChildren();
            status.textContent = '资源库连接失败：' + error.message;
        } finally {
            loading = false;
            refresh.disabled = false;
        }
    }

    refresh.addEventListener('click', load);
    search.addEventListener('input', render);
    typeFilter.addEventListener('change', render);
    void load();

    return { refresh: load };
}
