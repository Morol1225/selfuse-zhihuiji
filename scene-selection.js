// A selection is a pair of UTF-16 offsets into the processed body shown in the dialog.
export function chooseScenes(body) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.className = 'st-chatu8-scene-picker';
        dialog.setAttribute('aria-label', '选区生图');
        dialog.innerHTML = `<h3>选区生图</h3>
            <p>划选正文后点「添加选区」。每个选区指定一张图，预设剩余张数由 AI 选景。</p>
            <div class="scene-body" tabindex="0"></div>
            <div class="scene-controls"><button type="button" data-add>添加选区</button><span role="status"></span></div>
            <div class="scene-chips" aria-label="已选区域"></div>
            <footer><button type="button" data-cancel>取消</button><button type="button" data-send disabled>生成</button></footer>`;
        const article = dialog.querySelector('.scene-body');
        const chips = dialog.querySelector('.scene-chips');
        const status = dialog.querySelector('[role=status]');
        const send = dialog.querySelector('[data-send]');
        const ranges = [];
        let pending = null;
        function readSelection() {
            const sel = window.getSelection();
            if (!sel?.rangeCount || sel.isCollapsed) return null;
            const range = sel.getRangeAt(0);
            if (!article.contains(range.startContainer) || !article.contains(range.endContainer)) return null;
            const prefix = range.cloneRange();
            prefix.selectNodeContents(article);
            prefix.setEnd(range.startContainer, range.startOffset);
            const raw = range.toString();
            if (!raw.trim()) return null;
            const start = prefix.toString().length + raw.length - raw.trimStart().length;
            return { start, end: start + raw.trim().length };
        }
        function remember() {
            const current = readSelection();
            if (current) pending = current;
        }
        function render() {
            const scrollTop = article.scrollTop;
            article.replaceChildren();
            chips.replaceChildren();
            let cursor = 0;
            ranges.forEach(({start, end}, index) => {
                const mark = document.createElement('mark');
                mark.textContent = body.slice(start, end);
                mark.title = '选区 ' + (index + 1);
                article.append(body.slice(cursor, start), mark);
                cursor = end;
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.textContent = '移除选区 ' + (index + 1) + ' ×';
                remove.onclick = () => { ranges.splice(index, 1); pending = null; render(); };
                chips.append(remove);
            });
            article.append(body.slice(cursor));
            article.scrollTop = scrollTop;
            send.disabled = !ranges.length;
            status.textContent = '已指定 ' + ranges.length + ' 张';
        }
        document.addEventListener('selectionchange', remember);
        article.onpointerdown = () => { pending = null; };
        const add = dialog.querySelector('[data-add]');
        add.onpointerdown = e => { remember(); e.preventDefault(); };
        add.onclick = () => {
            const range = readSelection() || pending;
            if (!range) { status.textContent = '请先划选正文'; return; }
            if (ranges.some(r => r.start < range.end && range.start < r.end)) {
                status.textContent = '选区有重叠，请调整范围'; return;
            }
            ranges.push(range);
            ranges.sort((a, b) => a.start - b.start);
            pending = null;
            window.getSelection()?.removeAllRanges();
            render();
        };
        dialog.onclose = () => {
            document.removeEventListener('selectionchange', remember);
            dialog.remove();
            resolve(dialog.returnValue === 'generate' ? ranges : null);
        };
        send.onclick = () => dialog.close('generate');
        dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
        render();
        document.body.append(dialog);
        dialog.showModal();
    });
}

export function markedSceneBody(body, ranges) {
    let result = body;
    for (let i = ranges.length - 1; i >= 0; i--) {
        const { start, end } = ranges[i];
        result = result.slice(0, start) + '【选区' + (i + 1) + '开始】' + result.slice(start, end)
            + '【选区' + (i + 1) + '结束】' + result.slice(end);
    }
    return result;
}

export function sceneInstructions(count) {
    return `本次选区生图：正文中的 ${count} 个编号选区各占一张独立图片。根据全文、历史和角色资料判断指代、形态与服装，只画对应选区的瞬间。
总张数按当前预设执行，至少 ${count} 张。若预设要求更多图，自选其他场景补足（如需 5 张而有 2 个选区，另选 3 张）。在 <images> 外先写 <scene_total>总张数的阿拉伯数字</scene_total>。
按当前预设的图片格式输出。每张指定图的 regex 字段只填 SCENE_1、SCENE_2 等对应编号，每个编号恰用一次；其余自选图按原规则填写原文定位。标记与编号仅用于定位，不要放进绘图标签。`;
}

export function readSceneTotal(reply) {
    const match = reply.match(/<scene_total>\s*(\d+)\s*<\/scene_total>/i);
    const count = Number(match?.[1]);
    return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export function bindSceneImages(images, body, ranges, total, tags) {
    const seen = new Set();
    const prompts = new Set();
    const bound = images.map(image => {
        const start = image.tag.indexOf(tags.startTag);
        const stop = start < 0 ? -1 : image.tag.indexOf(tags.endTag, start + tags.startTag.length);
        const prompt = stop < 0 ? '' : image.tag.slice(start + tags.startTag.length, stop).trim();
        if (!prompt || prompts.has(prompt)) throw new Error('图片提示词缺失或重复，请为每一幕单独编写');
        prompts.add(prompt);
        const match = /^SCENE_(\d+)$/i.exec(image.regex.trim());
        if (!match) return { ...image, sceneFree: true };
        const id = Number(match[1]);
        if (id < 1 || id > ranges.length || seen.has(id)) throw new Error('选区编号重复或越界：' + image.regex);
        seen.add(id);
        const {start: selectionStart, end} = ranges[id - 1];
        const quote = body.slice(selectionStart, end).trimEnd().split(/\r?\n/).pop().slice(-80);
        const before = body.slice(0, end - quote.length);
        return { ...image, regex: quote, sceneAnchor: { occurrence: before.split(quote).length - 1,
            before: before.slice(-48), after: body.slice(end, end + 48) } };
    });
    const missing = ranges.map((_, i) => i + 1).filter(id => !seen.has(id));
    if (missing.length) throw new Error('缺少指定选区 ' + missing.join('、'));
    if (!Number.isSafeInteger(total) || total < ranges.length || total !== images.length) {
        throw new Error('计划总张数与有效图片数不符（计划 ' + (total || '未提供') + '，返回 ' + images.length + '）');
    }
    return bound;
}

// Regex rules and Markdown may change the visible text. Use neighbouring text to distinguish
// repeated quotes, then occurrence order. If the quote vanished, keep the image at the floor end.
export function sceneInsertPosition(text, image, from = 0) {
    const { occurrence, before, after } = image.sceneAnchor;
    const quote = image.regex;
    if (!quote) return text.length;
    let best = -1, bestScore = -1, nth = 0;
    for (let at = text.indexOf(quote, from); at !== -1; at = text.indexOf(quote, at + quote.length)) {
        const end = at + quote.length;
        let left = 0, right = 0;
        while (left < before.length && text[at - 1 - left] === before[before.length - 1 - left]) left++;
        while (right < after.length && text[end + right] === after[right]) right++;
        const score = left + right + (nth++ === occurrence ? 0.5 : 0);
        if (score > bestScore) { best = end; bestScore = score; }
    }
    return best < 0 ? text.length : best;
}
