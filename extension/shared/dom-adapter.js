(function (root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(commonJs ? require('./presentation.js') : root.W11Presentation);
  if (commonJs) module.exports = api;
  root.W11DomAdapter = api;
})(typeof globalThis === 'object' ? globalThis : this, function (presentationApi) {
  'use strict';

  // 來源：DarkTide-Web web/shared-render.mjs，origin/main 818f2cd2a6acd3962b6291c93e07b49dda05a4fe。
  const UNIT_LABELS = Object.freeze({
    percent: '%', ratio: '比例', seconds: '秒', s: '秒', count: '次', meters: '公尺',
    point: '點', 'dodge-count': '次閃避', 'stamina-point': '耐力點',
    'stamina-point-per-second': '耐力點／秒', 'normalized-speed-per-second': '標準化速度／秒', 'instance-count': '彈藥單位',
    'attack-power-point': '攻擊威力點', 'cleave-power-point': '鋸擊威力點',
  });

  function valueWithUnit(value, unit) {
    return String(value) + (unit && value !== '原始碼未公開' ? ' ' + (Object.hasOwn(UNIT_LABELS, unit) ? UNIT_LABELS[unit] : unit) : '');
  }

  const OWNED_ATTRIBUTE = 'data-w11-owned';
  const SECTION_LABELS = Object.freeze({
    effect: '效果',
    conditions: '條件',
    calculation: '計算',
    notes: '補充',
    extra: '額外'
  });
  function nodeText(element, overrides = null) {
    let output = '';
    function visit(node) {
      for (const child of node.childNodes || []) {
        if (child.nodeType === 3) output += overrides && overrides.has(child) ? overrides.get(child) : child.nodeValue;
        else if (child.nodeType === 1 && child.tagName === 'BR') output += '\n';
        else visit(child);
      }
    }
    visit(element);
    return output;
  }

  function textNodes(element) {
    const view = element.ownerDocument.defaultView;
    const walker = element.ownerDocument.createTreeWalker(element, view.NodeFilter.SHOW_TEXT);
    const result = [];
    while (walker.nextNode()) result.push(walker.currentNode);
    return result;
  }

  function restoredText(element, record) {
    const overrides = new Map((record && Array.isArray(record.changes) ? record.changes : [])
      .map((change) => [change.node, change.originalValue]));
    return textNodes(element).map((node) => overrides.has(node) ? overrides.get(node) : node.nodeValue).join('');
  }

  function recordOverrides(record) {
    return new Map((record && Array.isArray(record.changes) ? record.changes : [])
      .map((change) => [change.node, change.originalValue]));
  }

  function skillIdentityKey(anchor, document, detail) {
    const images = anchor && anchor.querySelectorAll ? [...anchor.querySelectorAll('img')] : [];
    const image = images.length === 1 ? images[0] : null;
    return JSON.stringify([detail ? 'detail' : 'ability', document && document.location && document.location.pathname || '',
      anchor && typeof anchor.href === 'string' ? anchor.href : '',
      image ? image.currentSrc || image.src || '' : '', image ? image.alt || '' : '']);
  }

  function isEditableElement(element) {
    let current = element;
    while (current && current.nodeType === 1) {
      if (current.isContentEditable === true) return true;
      if (current.hasAttribute && current.hasAttribute('contenteditable')) {
        const value = current.getAttribute('contenteditable').trim().toLowerCase();
        if (value === 'false') return false;
        if (value === '' || value === 'true' || value === 'plaintext-only') return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  function protectedElement(element) {
    return isEditableElement(element) || !!(element && element.closest && element.closest(
      'input, textarea, select, option, .ck-content, .ck-editor, '
      + '#description, #guide, #guide-content, .build-guide, .darktide-description, '
      + '.guide-content, .article, article, [data-w11-protected="true"]'
    ));
  }

  function hasSupportedAbilityRoute(anchor) {
    const href = anchor && anchor.href;
    if (typeof href !== 'string' || !href) return false;
    try {
      const url = new URL(href, anchor.ownerDocument.baseURI);
      return url.protocol === 'https:' && url.hostname === 'darktide.gameslantern.com'
        && !url.port && !url.username && !url.password
        && /^\/abilities\/[a-z0-9-]+\/?$/i.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function abilityDetailDocument(document) {
    if (!document || !document.location || typeof document.location.href !== 'string') return false;
    try {
      const url = new URL(document.location.href);
      return url.protocol === 'https:' && url.hostname === 'darktide.gameslantern.com'
        && !url.port && !url.username && !url.password && !url.search && !url.hash
        && /^\/abilities\/[a-z0-9-]+\/?$/i.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function legacyParagraphBreaks(element) {
    const breaks = [];
    function visit(node) {
      for (const child of node.childNodes || []) {
        if (child.nodeType === 1 && child.tagName === 'BR') breaks.push(child);
        else visit(child);
      }
    }
    visit(element);
    if (breaks.length !== 2 || breaks[0].parentElement !== breaks[1].parentElement) return false;
    let node = breaks[0].nextSibling;
    while (node && node !== breaks[1]) {
      if (node.nodeType !== 3 || !/^\s*$/.test(node.nodeValue || '')) return false;
      node = node.nextSibling;
    }
    return node === breaks[1];
  }

  // Keep the site's BRs and intervening whitespace as actual nodes. A separator
  // consists of exactly two direct BRs separated/followed only by whitespace.
  function paragraphLayout(element) {
    const nodes = [...element.childNodes], groups = [[]], separators = [];
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (node.nodeType !== 1 || node.tagName !== 'BR') { groups.at(-1).push(node); continue; }
      const separator = [node];
      while (nodes[index + 1]?.nodeType === 3 && /^\s*$/.test(nodes[index + 1].nodeValue || '')) separator.push(nodes[++index]);
      const next = nodes[++index];
      if (!next || next.nodeType !== 1 || next.tagName !== 'BR') return null;
      separator.push(next);
      while (nodes[index + 1]?.nodeType === 3 && /^\s*$/.test(nodes[index + 1].nodeValue || '')) separator.push(nodes[++index]);
      if (separator.some(n => n.nodeType === 1 && n.attributes.length !== 0)) return null;
      separators.push(separator); groups.push([]);
    }
    return { groups, separators };
  }

  function observedParagraphBreaks(element) {
    const layout = paragraphLayout(element);
    return !!layout && layout.groups.length > 1 && layout.groups.every(childNodes => knownInlineDescription({ childNodes }));
  }

  function knownInlineDescription(element) {
    return [...element.childNodes].every(node => node.nodeType === 3 || (
      node.nodeType === 1 && node.tagName === 'SPAN' && node.attributes.length === 1
      && node.hasAttribute('style')
      && /^\s*color\s*:\s*rgb\(\s*226\s*,\s*199\s*,\s*126\s*\)\s*;?\s*$/i.test(node.getAttribute('style'))
      && node.childNodes.length === 1 && node.childNodes[0].nodeType === 3
    ));
  }

  function supportedDescription(element) {
    // The established two-BR collector and renderer remain an unchanged pair.
    return legacyParagraphBreaks(element) || observedParagraphBreaks(element) || knownInlineDescription(element);
  }

  // Bind each existing span to the English token at that position. Equal numeric
  // displays never participate in selecting a span for a Chinese parameter.
  function planInlineDescription(element, resolution, document) {
    if (!knownInlineDescription(element) || resolution?.status !== 'resolved') return null;
    const { english, chinese } = resolution;
    const originalNodes = [...element.childNodes], bindings = new Map();
    let cursor = 0;
    for (let index = 0; index < english.parts.length; index += 1) {
      let literal = '';
      while (originalNodes[cursor]?.nodeType === 3) literal += originalNodes[cursor++].nodeValue;
      if (literal !== english.parts[index]) return null;
      const parameter = english.params[index];
      if (!parameter) continue;
      const span = originalNodes[cursor++];
      if (!span || span.nodeType !== 1 || !presentationApi.matchesParameterDisplay(parameter, span.childNodes[0].nodeValue)) return null;
      if (!bindings.has(parameter.key)) bindings.set(parameter.key, []);
      bindings.get(parameter.key).push(span);
    }
    if (cursor !== originalNodes.length) return null;
    const writtenNodes = [], writes = [];
    for (let index = 0; index < chinese.parts.length; index += 1) {
      const text = document.createTextNode(''); writtenNodes.push(text);
      writes.push({ node: text, value: chinese.parts[index], generated: true });
      const parameter = chinese.params[index];
      if (!parameter) continue;
      const span = bindings.get(parameter.key)?.shift();
      if (!span) return null;
      writtenNodes.push(span); writes.push({ node: span.childNodes[0], value: parameter.kind === 'name' ? parameter.display : span.childNodes[0].nodeValue });
    }
    return { element, originalNodes, writtenNodes, writes };
  }

  function planDescription(element, resolution, document) {
    if (resolution?.status !== 'resolved') return null;
    const layout = paragraphLayout(element);
    if (!layout || layout.groups.length !== resolution.paragraphs.length) return null;
    const plans = layout.groups.map((childNodes, index) => {
      // HTML parsing can coalesce the newline after the second BR with the
      // following literal. Preserve that newline without relaxing the literal.
      const prefix = index && childNodes[0]?.nodeType === 3 ? /^\r?\n/.exec(childNodes[0].nodeValue)?.[0] || '' : '';
      const paragraph = resolution.paragraphs[index];
      const prefixed = plan => ({ ...plan, parts: plan.parts.map((part, i) => i ? part : prefix + part) });
      return planInlineDescription({ childNodes }, { status: 'resolved', english: prefixed(paragraph.english), chinese: prefixed(paragraph.chinese) }, document);
    });
    if (plans.some(plan => !plan)) return null;
    return { element, originalNodes: [...element.childNodes], writes: plans.flatMap(plan => plan.writes),
      writtenNodes: plans.flatMap((plan, index) => [...(layout.separators[index - 1] || []), ...plan.writtenNodes]) };
  }

  function hasWrittenStructure(change) {
    return change.element.childNodes.length === change.writtenNodes.length
      && change.writtenNodes.every((node, index) => change.element.childNodes[index] === node);
  }

  function hasKnownAbilityShape(anchor) {
    if (!anchor || anchor.tagName !== 'A' || !anchor.classList.contains('flex')
      || !anchor.classList.contains('items-center') || !anchor.classList.contains('gap-2')
      || !hasSupportedAbilityRoute(anchor)) return false;
    if (anchor.querySelector('a, button, input, textarea, select')) return false;
    if ([...anchor.querySelectorAll('[contenteditable]')].some(isEditableElement)) return false;
    const images = anchor.querySelectorAll('img');
    const names = anchor.querySelectorAll('.font-teko');
    const descriptions = anchor.querySelectorAll('.text-xs');
    return images.length === 1 && names.length === 1 && descriptions.length === 1
      && names[0].tagName === 'DIV' && descriptions[0].tagName === 'DIV'
      && names[0].parentElement === descriptions[0].parentElement;
  }

  function hasUnownedNameElement(element, isOwned) {
    for (const child of element.children || []) {
      if (!isOwned(child) || hasUnownedNameElement(child, isOwned)) return true;
    }
    return !element.children && !!element.childElementCount;
  }
  function hasKnownAbilityTooltipShape(tooltip, isOwned = () => false) {
    if (!tooltip || protectedElement(tooltip)) return null;
    const isBuildTooltip = tooltip.matches('div.fixed.max-w-sm.w-full.pointer-events-none')
      && !!tooltip.closest('#darktide-build-editor');
    const isGlobalTooltip = tooltip.id === 'gameslantern-tooltip';
    if (!isBuildTooltip && !isGlobalTooltip) return null;
    const typeRows = tooltip.querySelectorAll('div.flex.justify-between');
    if (typeRows.length > 1 || (typeRows.length === 1 && (typeRows[0].children.length !== 1
      || typeRows[0].children[0].tagName !== 'DIV' || typeRows[0].children[0].childElementCount !== 0
      || !typeRows[0].children[0].textContent.trim()))) return null;
    const names = tooltip.querySelectorAll('div.text-lg');
    const descriptions = tooltip.querySelectorAll('div.font-normal');
    if (names.length !== 1 || descriptions.length !== 1 || names[0].nextElementSibling !== descriptions[0]
      || names[0].parentElement !== descriptions[0].parentElement
      || protectedElement(names[0]) || protectedElement(descriptions[0])
      || textNodes(names[0]).filter(node => !isOwned(node)).length !== 1 || hasUnownedNameElement(names[0], isOwned)
      || descriptions[0].querySelector('script, style, iframe, object, embed, template')
      || !supportedDescription(descriptions[0])) return null;
    return { nameElement: names[0], descriptionElement: descriptions[0], tooltip: true, buildTooltip: isBuildTooltip };
  }

  function hasKnownAbilityDetailShape(container, isOwned = () => false) {
    if (!container || protectedElement(container) || !container.matches('div.shadow-md.border.max-w-sm')) return null;
    const names = container.querySelectorAll('div.text-lg');
    const descriptions = container.querySelectorAll('div.font-normal.leading-5');
    if (names.length !== 1 || descriptions.length !== 1 || names[0].nextElementSibling !== descriptions[0]
      || names[0].parentElement !== descriptions[0].parentElement
      || protectedElement(names[0]) || protectedElement(descriptions[0])
      || textNodes(names[0]).filter(node => !isOwned(node)).length !== 1 || hasUnownedNameElement(names[0], isOwned)
      || descriptions[0].querySelector('a, button, input, textarea, select, script, style, iframe, object, embed, template')
      || !supportedDescription(descriptions[0])) return null;
    for (const element of descriptions[0].querySelectorAll('*')) {
      if (!isOwned(element) && !['SPAN', 'BR'].includes(element.tagName)) return null;
    }
    return { anchor: container, nameElement: names[0], descriptionElement: descriptions[0], detail: true };
  }

  function collectSkillSlots(root, isOwned = () => false) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const document = root.nodeType === 9 ? root : root.ownerDocument;
    const slots = [];
    for (const anchor of root.querySelectorAll('a.flex.items-center.gap-2')) {
      if (protectedElement(anchor) || !hasKnownAbilityShape(anchor)) continue;
      const nameElement = anchor.querySelector('.font-teko');
      const descriptionElement = anchor.querySelector('.text-xs');
      if (textNodes(nameElement).filter(node => !isOwned(node)).length !== 1
        || hasUnownedNameElement(nameElement, isOwned)) continue;
      if (!supportedDescription(descriptionElement)) continue;
      if (descriptionElement.querySelector('script, style, iframe, object, embed, template')) continue;
      slots.push(Object.freeze({ anchor, nameElement, descriptionElement,
        identityKey: skillIdentityKey(anchor, document, false) }));
    }
    const tooltipSeen = new Set(slots.map((slot) => slot.nameElement));
    for (const tooltip of root.querySelectorAll('#gameslantern-tooltip, #darktide-build-editor div.fixed.max-w-sm.w-full.pointer-events-none')) {
      const shape = hasKnownAbilityTooltipShape(tooltip, isOwned);
      if (!shape || tooltipSeen.has(shape.nameElement)) continue;
      tooltipSeen.add(shape.nameElement);
      slots.push(Object.freeze({ anchor: tooltip, ...shape,
        identityKey: skillIdentityKey(tooltip, document, false) }));
    }
    if (abilityDetailDocument(document)) {
      const containers = [...root.querySelectorAll('div.shadow-md.border.max-w-sm')];
      if (containers.length === 1) {
        const detail = hasKnownAbilityDetailShape(containers[0], isOwned);
        if (detail) slots.push(Object.freeze({ ...detail,
          identityKey: skillIdentityKey(detail.anchor, document, true) }));
      }
    }
    return slots;
  }

  function inspectPatchSelection(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return Object.freeze({ status: 'absent', region: null });
    const editor = root.matches && root.matches('#darktide-build-editor')
      ? root : root.querySelector('#darktide-build-editor');
    if (!editor) return Object.freeze({ status: 'absent', region: null });
    const headings = [...editor.querySelectorAll('h2')]
      .filter((heading) => heading.textContent.replace(/\s+/g, ' ').trim() === 'Talent Tree Patch');
    if (headings.length === 0) return Object.freeze({ status: 'absent', region: null });
    if (headings.length !== 1) return Object.freeze({ status: 'ambiguous', region: editor });
    const heading = headings[0];
    let selected = [];
    const candidateRegions = [heading.parentElement, heading.nextElementSibling,
      heading.parentElement && heading.parentElement.nextElementSibling]
      .filter((region, index, regions) => region && region !== editor && editor.contains(region)
        && regions.indexOf(region) === index);
    for (const region of candidateRegions) {
      selected = [...(region.tagName === 'BUTTON' ? [region] : []), ...region.querySelectorAll('button')]
        .filter((button) => button.classList.contains('bg-primary/20'));
      if (selected.length) return selected.length === 1
        ? Object.freeze({ status: 'selected', label: [...selected[0].childNodes]
          .filter((node) => node.nodeType === 3).map((node) => node.nodeValue)
          .join(' ').replace(/\s+/g, ' ').trim(), region })
        : Object.freeze({ status: 'ambiguous', region });
    }
    return Object.freeze({ status: 'ambiguous', region: candidateRegions[0] || null });
  }

  function readSelectedPatchLabel(root) {
    const result = inspectPatchSelection(root);
    if (result.status === 'selected' && !result.label) return Object.freeze({ status: 'ambiguous' });
    return result.status === 'selected'
      ? Object.freeze({ status: 'selected', label: result.label })
      : Object.freeze({ status: result.status });
  }

  function patchSelectionRegion(root) {
    return inspectPatchSelection(root).region;
  }

  function paragraphGroups(element) {
    const tokens = [];
    function visit(node) {
      for (const child of node.childNodes || []) {
        if (child.nodeType === 3) tokens.push(child);
        else if (child.nodeType === 1 && child.tagName === 'BR') tokens.push(null);
        else visit(child);
      }
    }
    visit(element);
    const groups = [];
    let group = [];
    for (let index = 0; index < tokens.length; index += 1) {
      if (tokens[index] !== null) {
        group.push(tokens[index]);
        continue;
      }
      let secondBreak = index + 1;
      const whitespace = [];
      while (secondBreak < tokens.length && tokens[secondBreak] !== null
        && tokens[secondBreak].nodeType === 3 && /^\s*$/.test(tokens[secondBreak].nodeValue || '')) {
        whitespace.push(tokens[secondBreak]);
        secondBreak += 1;
      }
      if (tokens[secondBreak] === null) {
        group.push(...whitespace);
        index = secondBreak;
      }
      groups.push(group);
      group = [];
    }
    groups.push(group);
    return groups;
  }

  function planParagraphWrites(nodes, target, parameterValues) {
    if (!nodes.length) return null;
    const pins = [];
    for (const node of nodes) {
      const value = node.nodeValue.trim();
      if (parameterValues.includes(value)) pins.push({ node, value, index: nodes.indexOf(node) });
    }
    if (pins.length === 0) return [{ node: nodes[0], value: target }, ...nodes.slice(1).map((node) => ({ node, value: '' }))];

    const writes = [];
    let targetOffset = 0;
    let nodeOffset = 0;
    for (const pin of pins) {
      const occurrence = target.indexOf(pin.value, targetOffset);
      if (occurrence < 0 || target.indexOf(pin.value, occurrence + pin.value.length) >= 0) return null;
      const between = nodes.slice(nodeOffset, pin.index);
      const prefix = target.slice(targetOffset, occurrence);
      if (prefix && between.length === 0) return null;
      if (between.length) {
        writes.push({ node: between[0], value: prefix });
        for (const emptyNode of between.slice(1)) writes.push({ node: emptyNode, value: '' });
      }
      if (pin.node.nodeValue !== target.slice(occurrence, occurrence + pin.value.length)) return null;
      writes.push({ node: pin.node, value: pin.value });
      nodeOffset = pin.index + 1;
      targetOffset = occurrence + pin.value.length;
    }
    const trailing = nodes.slice(nodeOffset);
    const suffix = target.slice(targetOffset);
    if (suffix && trailing.length === 0) return null;
    if (trailing.length) {
      writes.push({ node: trailing[0], value: suffix });
      for (const emptyNode of trailing.slice(1)) writes.push({ node: emptyNode, value: '' });
    }
    return writes;
  }

  function makeDetails(document, model) {
    const sections = model.detailSections.filter((section) => SECTION_LABELS[section.sectionId]
      && section.items.some((item) => typeof item === 'string' && item.trim()));
    const hasErrata = model.errata.some((row) => typeof row === 'string' && row.trim());
    const hasTerms = model.terms.some((row) => row && typeof row.text === 'string' && row.text.trim());
    if (sections.length === 0 && !hasErrata && !hasTerms) return null;

    const panel = document.createElement('div');
    panel.setAttribute(OWNED_ATTRIBUTE, 'details');
    panel.className = 'w11-extension-panel';
    if (hasErrata) {
      const section = document.createElement('section');
      section.className = 'w11-extension-errata';
      const heading = document.createElement('h4');
      heading.textContent = '勘誤';
      section.append(heading);
      const list = document.createElement('ul');
      for (const value of model.errata) {
        if (typeof value !== 'string' || !value.trim()) continue;
        const item = document.createElement('li');
        item.textContent = value;
        list.append(item);
      }
      section.append(list);
      panel.append(section);
    }
    if (sections.length || hasTerms) {
      const details = document.createElement('details');
      details.className = 'w11-extension-details';
      const summary = document.createElement('summary');
      summary.textContent = '詳細說明';
      details.append(summary);
      for (const section of sections) {
        const wrapper = document.createElement('section');
        wrapper.className = 'w11-extension-section';
        const heading = document.createElement('h4');
        heading.textContent = SECTION_LABELS[section.sectionId];
        wrapper.append(heading);
        const list = document.createElement('ul');
        for (const value of section.items) {
          if (typeof value !== 'string' || !value.trim()) continue;
          const item = document.createElement('li');
          item.textContent = value;
          list.append(item);
        }
        wrapper.append(list);
        details.append(wrapper);
      }
      if (hasTerms) {
        const section = document.createElement('section');
        section.className = 'w11-extension-terms';
        const heading = document.createElement('h4');
        heading.textContent = '術語';
        section.append(heading);
        const list = document.createElement('ul');
        for (const term of model.terms) {
          if (!term || typeof term.text !== 'string' || !term.text.trim()) continue;
          const item = document.createElement('li');
          item.textContent = term.text;
          list.append(item);
        }
        section.append(list);
        details.append(section);
      }
      panel.append(details);
    }
    return panel;
  }

  function appendMarkedText(element, text, rows) {
    const document = element.ownerDocument;
    let position = 0;
    for (const row of [...rows].sort((a, b) => a.start - b.start)) {
      if (row.start < position || row.end > text.length) continue;
      element.append(document.createTextNode(text.slice(position, row.start)));
      const mark = document.createElement('mark'); mark.className = 'glat-errata-mark'; mark.textContent = text.slice(row.start, row.end); element.append(mark);
      const note = document.createElement('small'); note.className = 'glat-errata-note'; note.textContent = '（勘誤：' + row.corrected + '）'; element.append(note);
      position = row.end;
    }
    element.append(document.createTextNode(text.slice(position)));
  }

  function makeWeaponOfficial(document, mark) {
    const official = mark && mark.official;
    const resolvedText = typeof official?.resolvedText === 'string' ? official.resolvedText : '';
    if (!resolvedText.trim() || resolvedText.trim() === String(mark.name || '').trim()) return null;

    const section = document.createElement('section');
    section.className = 'w11-extension-official';
    const heading = document.createElement('h4');
    heading.textContent = '官方繁體中文';
    const resolved = document.createElement('p');
    resolved.className = 'w11-extension-official-text';
    appendMarkedText(resolved, resolvedText, (mark.anchoredErrata || []).filter(row => row.field === 'official'));
    section.append(heading, resolved);

    const sourceText = typeof official.sourceText === 'string' ? official.sourceText : '';
    if (sourceText.trim() && sourceText !== resolvedText) {
      const source = document.createElement('details');
      source.className = 'w11-extension-official-source';
      const summary = document.createElement('summary');
      summary.textContent = '查看官方原始字串';
      const original = document.createElement('p');
      original.textContent = sourceText;
      source.append(summary, original);
      section.append(source);
    }
    return section;
  }

  function addSection(parent, heading, lines) {
    if (!lines.length) return;
    const document = parent.ownerDocument;
    const section = document.createElement('section');
    const title = document.createElement('h4'); title.textContent = heading; section.append(title);
    const list = document.createElement('ul');
    for (const line of lines) { const li = document.createElement('li'); li.textContent = line; list.append(li); }
    section.append(list); parent.append(section);
  }

  function makeTierTable(document, rows) {
    if (!rows?.length) return null;
    const table = document.createElement('table'); table.className = 'w11-extension-tier-table';
    const caption = document.createElement('caption'); caption.textContent = '等級 × 數值'; table.append(caption);
    const keys = [...new Set(rows.flatMap(row => row.params.map(p => p.key)))];
    const head = document.createElement('tr');
    for (const label of ['等級', ...keys]) { const th = document.createElement('th'); th.textContent = label; head.append(th); }
    table.append(head);
    for (const row of rows) {
      const tr = document.createElement('tr'); const th = document.createElement('th'); th.textContent = 'LV' + row.tier; tr.append(th);
      for (const key of keys) { const p = row.params.find(p => p.key === key); const td = document.createElement('td'); td.textContent = p ? valueWithUnit(p.value, p.unit) : '原始碼未公開'; tr.append(td); }
      table.append(tr);
    }
    return table;
  }

  function makeWeaponPanel(document, family, initialMark) {
    const panel = document.createElement('section'); panel.setAttribute(OWNED_ATTRIBUTE, 'weapon'); panel.className = 'w11-extension-weapon';
    const heading = document.createElement('h2'); heading.textContent = family.translatedName || family.nativeName; panel.append(heading);
    const controls = document.createElement('div'); panel.append(controls);
    const content = document.createElement('div'); panel.append(content);
    function renderMark(mark) {
      content.replaceChildren();
      const title = document.createElement('h3'); appendMarkedText(title, (mark.name || mark.nativeName) + '／' + mark.markLabel, (mark.anchoredErrata || []).filter(row => row.field === 'name')); content.append(title);
      const official = makeWeaponOfficial(document, mark); if (official) content.append(official);
      const fallback = official ? [] : (mark.anchoredErrata || []).filter(row => row.field === 'official').map(row => row.fallback);
      const details = makeDetails(document, { ...mark, errata: [...mark.errata, ...fallback] }); if (details) content.append(details);
      for (const bar of mark.bars || []) addSection(content, bar.name.zh || bar.name.en || bar.id,
        bar.stats.map(stat => (stat.name.zh || stat.name.en || stat.key) + '：' + stat.min + '～' + stat.max));
      addSection(content, '動作', (mark.actions || []).map(a => (a.name.zh || a.name.en || a.id) + '（' + a.slot + '／' + a.type + '）'));
      addSection(content, '可用祝福', (mark.blessings || []).map(b => b.name));
      if (Array.isArray(mark.curves) && mark.curves.length) {
        addSection(content, '屬性曲線', mark.curves.flatMap(curve => curve.unavailable ? [curve.label + '：無法取得'] : [curve.label, ...curve.knots.map(k =>
          '來源曲線節點：輸入 ' + valueWithUnit(k.input, curve.inputUnit) + '，輸出 ' + valueWithUnit(k.output, curve.outputUnit))]));
      }
      if (Array.isArray(mark.attackCombos) && mark.attackCombos.length) {
        addSection(content, '攻擊組合', mark.attackCombos.map(combo => combo.label + '：' + (combo.unavailable ? '無法取得' : combo.steps.map(step => step.label + '（' + step.kind + '）').join(' → '))));
      }
    }
    for (const mark of family.marks) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = mark.markLabel;
      button.setAttribute('aria-pressed', String(mark.markId === initialMark.markId));
      button.addEventListener('click', () => { for (const other of controls.children) other.setAttribute('aria-pressed', String(other === button)); renderMark(mark); });
      controls.append(button);
    }
    renderMark(initialMark); return panel;
  }

  function canonicalWeaponPage(href) {
    if (typeof href !== 'string') return false;
    try {
      const url = new URL(href);
      return url.protocol === 'https:' && url.hostname === 'darktide.gameslantern.com'
        && !url.port && !url.username && !url.password && !url.search && !url.hash
        && /^\/weapons\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i.test(url.pathname);
    } catch (_) { return false; }
  }

  function supportedWeaponImage(source, document) {
    if (typeof source !== 'string' || !source) return false;
    try {
      const url = new URL(source, document.baseURI);
      return url.protocol === 'https:' && ['gameslantern.com', 'darktide.gameslantern.com'].includes(url.hostname)
        && !url.port && !url.username && !url.password && !url.search && !url.hash
        && url.pathname.startsWith('/storage/sites/darktide/weapons/')
        && /\.(?:png|webp|jpe?g)$/i.test(url.pathname);
    } catch (_) { return false; }
  }

  function collectWeaponSlots(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    const document = root.nodeType === 9 ? root : root.ownerDocument;
    const href = document && document.location && document.location.href;
    if (!canonicalWeaponPage(href)) return [];
    const slots = [];
    for (const heading of root.querySelectorAll('h1')) {
      const container = heading.parentElement;
      if (!container || !container.matches('div.relative.flex.justify-center.pb-4.w-full')) continue;
      const elements = [...heading.children];
      if (elements.length !== 3 || elements[0].tagName !== 'SPAN' || elements[1].tagName !== 'BR'
        || elements[2].tagName !== 'SPAN' || elements[0].childElementCount !== 0
        || textNodes(elements[0]).length !== 1 || protectedElement(heading)) continue;
      const nativeTitle = elements[0].textContent;
      if (!nativeTitle || !nativeTitle.trim()) continue;
      const mirrorCandidates = [...container.children].filter((child) => child !== heading
        && child.tagName === 'DIV' && isWeaponTitleMirror(child, nativeTitle, elements[2].textContent));
      if (mirrorCandidates.length !== 1) continue;
      const mirror = mirrorCandidates[0];
      const mirrorTitleElement = mirror.children[0];
      const outlineTitleNodes = textNodes(mirrorTitleElement);
      if (outlineTitleNodes.length !== 1
        || visibleLine(outlineTitleNodes[0].nodeValue) !== visibleLine(nativeTitle)) continue;
      let imageScope = container;
      while (imageScope && !(imageScope.matches('.relative')
        && imageScope.querySelectorAll('img[alt="Header Image"]').length === 1)) {
        imageScope = imageScope.parentElement;
      }
      if (!imageScope) continue;
      const image = imageScope.querySelector('img[alt="Header Image"]');
      if (!image || !supportedWeaponImage(image.currentSrc || image.src, document)) continue;
      slots.push(Object.freeze({ anchor: heading, heading, container, mirror, mirrorTitleElement,
        titleSpan: elements[0], titleNode: textNodes(elements[0])[0], outlineTitleNode: outlineTitleNodes[0],
        headerRegion: imageScope, image, document,
        identityKey: JSON.stringify([document.location.href, image.alt, image.currentSrc || image.src]) }));
    }
    return slots;
  }

  function visibleLine(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function isWeaponTitleMirror(element, title, subtitle) {
    const children = [...element.children];
    return children.length === 3 && children[0].tagName === 'SPAN' && children[1].tagName === 'BR'
      && children[2].tagName === 'SPAN' && children[0].childElementCount === 0
      && children[2].childElementCount === 0 && textNodes(children[0]).length === 1
      && textNodes(children[2]).length === 1
      && visibleLine(children[0].textContent) === visibleLine(title)
      && visibleLine(children[2].textContent) === visibleLine(subtitle);
  }

  function replaceUniquePhrase(value, source, replacement) {
    if (typeof value !== 'string' || typeof source !== 'string' || !source || typeof replacement !== 'string') return null;
    const index = value.indexOf(source);
    if (index < 0 || value.indexOf(source, index + source.length) >= 0) return null;
    return value.slice(0, index) + replacement + value.slice(index + source.length);
  }

  function createDomAdapter({ document = globalThis.document } = {}) {
    if (!document || typeof document.createElement !== 'function') throw new TypeError('a DOM document is required');
    const owned = new WeakSet();
    let tooltipDetails = null;
    function isOwned(node) { return owned.has(node); }
    function registerOwned(node) {
      owned.add(node);
      for (const child of node.childNodes || []) registerOwned(child);
    }

    function observe(slot, record = null) {
      const overrides = recordOverrides(record);
      return Object.freeze({
        structure: slot.detail ? 'gameslantern-ability-detail-v1' : 'gameslantern-ability-card-v1',
        ...(slot.gameslanternId === undefined ? {} : { gameslanternId: slot.gameslanternId }),
        name: restoredText(slot.nameElement, record),
        description: nodeText(record?.descriptionChange
          ? { childNodes: record.descriptionChange.originalNodes } : slot.descriptionElement, overrides)
      });
    }

    function observeWeapon(slot, record = null) {
      if (!slot || !slot.document || !slot.image) return null;
      return Object.freeze({
        structure: 'gameslantern-weapon-detail-v1',
        ...(slot.gameslanternId === undefined ? {} : { gameslanternId: slot.gameslanternId }),
        href: slot.document.location.href,
        title: restoredText(slot.titleSpan, record),
        mirrorTitle: restoredText(slot.mirrorTitleElement, record),
        imageAlt: slot.image.alt,
        imageSrc: slot.image.currentSrc || slot.image.src
      });
    }

    function dismissTooltipDetails() {
      tooltipDetails?.dispose();
    }

    function trackBuildTooltipDetails(anchor, panel) {
      dismissTooltipDetails();
      const view = document.defaultView;
      if (!panel?.querySelector('summary') || !document.body || typeof view?.AbortController !== 'function') return null;
      const editor = anchor.closest('#darktide-build-editor');
      const listeners = new view.AbortController();
      const capture = { capture: true, signal: listeners.signal };
      const gap = 16;
      let detached = false;

      function dispose() {
        listeners.abort();
        if (detached) panel.remove();
        if (tooltipDetails === interaction) tooltipDetails = null;
      }

      function closeWithEscape(event) {
        if (event.key === 'Escape') dispose();
      }

      function transfer(event) {
        if (event.pointerType !== 'mouse' || !anchor.isConnected || !event.relatedTarget || !editor.contains(event.target)) return;
        const bounds = anchor.getBoundingClientRect();
        const nearTooltip = point => point.clientX >= bounds.left - gap && point.clientX <= bounds.right + gap
          && point.clientY >= bounds.top - gap && point.clientY <= bounds.bottom + gap;
        if (!nearTooltip(event)) return;

        // The editor owns the tooltip and removes it as the pointer leaves the icon.
        // Move only our disclosure before that happens and leave native events intact.
        const rect = panel.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        document.removeEventListener('pointerout', transfer, true);
        const top = Math.max(8, Math.min(rect.top, view.innerHeight - 64));
        const left = Math.max(8, Math.min(rect.left, view.innerWidth - rect.width - 8));
        panel.classList.add('w11-extension-detached-tooltip');
        panel.style.top = `${top}px`;
        panel.style.left = `${left}px`;
        panel.style.width = `${Math.min(rect.width, view.innerWidth - left - 8)}px`;
        panel.style.maxHeight = `min(24rem, ${view.innerHeight - top - 8}px)`;
        document.body.append(panel);
        detached = true;

        let entered = false;
        document.addEventListener('pointermove', move => {
          if (panel.contains(move.target)) entered = true;
          else if (entered || !nearTooltip(move)) dispose();
        }, capture);
        document.addEventListener('pointerdown', down => {
          if (!panel.contains(down.target)) dispose();
        }, capture);
        document.addEventListener('scroll', scroll => {
          if (!panel.contains(scroll.target)) dispose();
        }, capture);
        document.addEventListener('keydown', closeWithEscape, capture);
        view.addEventListener('resize', dispose, { signal: listeners.signal });
        view.addEventListener('blur', dispose, { signal: listeners.signal });
      }

      const interaction = { dispose, isDetached: () => detached && panel.isConnected };
      tooltipDetails = interaction;
      document.addEventListener('pointerout', transfer, capture);
      return interaction;
    }

    function applySkill(slot, model) {
      if (!slot || !model || slot.anchor.isConnected === false || protectedElement(slot.anchor)
        || !presentationApi.matchesSkillObservation(model, observe(slot))) return null;
      // Preserve byte-identical output for the established two-BR matches,
      // including the historic title-only results. New matches use a full plan.
      const inline = !(legacyParagraphBreaks(slot.descriptionElement)
        && presentationApi.matchesLegacySkillObservation(model, observe(slot)));
      const descriptionChange = inline
        ? planDescription(slot.descriptionElement, model.descriptionResolution, document) : null;
      if (inline && !descriptionChange) return null;
      const existingDetails = slot.tooltip || slot.detail
        ? slot.anchor.querySelector('[data-w11-owned="details"]')
        : slot.anchor.parentElement.querySelector(':scope > [' + OWNED_ATTRIBUTE + '="details"]');
      if (existingDetails) return null;
      const targetParagraphs = typeof model.translatedDescription === 'string' ? model.translatedDescription.split('\n\n') : [];
      const groups = paragraphGroups(slot.descriptionElement);

      const writes = [];
      const titleNode = textNodes(slot.nameElement)[0];
      if (typeof model.translatedName === 'string') writes.push({ node: titleNode, value: model.translatedName });
      const parameterValues = Object.values(model.translationParams).filter((value) => typeof value === 'string' && value.trim());
      const descriptionWrites = descriptionChange ? descriptionChange.writes : [];
      const legacyTemplate = /[{}]/.test(model.nativeDescription || '');
      for (let index = 0; !inline && !legacyTemplate && targetParagraphs.length === groups.length && index < groups.length; index += 1) {
        const groupWrites = planParagraphWrites(groups[index], targetParagraphs[index], parameterValues);
        if (!groupWrites) { descriptionWrites.length = 0; break; }
        descriptionWrites.push(...groupWrites);
      }
      writes.push(...descriptionWrites);
      const changes = [];
      for (const row of writes) {
        if (row.node.nodeValue === row.value && !row.generated) continue;
        changes.push({ node: row.node, originalValue: row.node.nodeValue, writtenValue: row.value });
      }
      const pending = [...(model.anchoredErrata || [])];
      const inserted = [];
      for (const field of ['name', 'official']) {
        const full = field === 'name' ? model.translatedName : model.translatedDescription;
        // Inline descriptions must retain only their native colored spans. Keep
        // official errata in the existing details fallback instead of inserting marks.
        const candidates = field === 'name' ? writes.filter(row => row.node === titleNode) : inline ? [] : descriptionWrites;
        let cursor = 0;
        for (const row of candidates) {
          if (!row.value) continue;
          const offset = full.indexOf(row.value, cursor);
          if (offset < 0) continue;
          cursor = offset + row.value.length;
          const selected = pending.filter(a => a.field === field && a.start >= offset && a.end <= cursor).sort((a, b) => a.start - b.start);
          let end = offset;
          const accepted = selected.filter(a => { if (a.start < end) return false; end = a.end; return true; });
          if (!accepted.length) continue;
          let change = changes.find(c => c.node === row.node);
          if (!change) { change = { node: row.node, originalValue: row.node.nodeValue, writtenValue: row.value }; changes.push(change); }
          const fragment = document.createElement('span');
          appendMarkedText(fragment, row.value, accepted.map(a => ({ ...a, start: a.start - offset, end: a.end - offset })));
          inserted.push({ node: row.node, fragment, change, accepted });
          for (const a of accepted) pending.splice(pending.indexOf(a), 1);
        }
      }
      const details = makeDetails(document, { ...model, errata: [...model.errata, ...pending.map(a => a.fallback)] });
      if (!changes.length && !details) return null;
      if (details && slot.tooltip) details.classList.add('w11-extension-tooltip-panel');
      for (const change of changes) change.node.nodeValue = change.writtenValue;
      if (descriptionChange) slot.descriptionElement.replaceChildren(...descriptionChange.writtenNodes);
      const ownedNodes = details ? [details] : [];
      for (const entry of inserted) {
        const { node, fragment, change } = entry;
        const children = [...fragment.childNodes];
        node.nodeValue = children.shift().nodeValue;
        change.writtenValue = node.nodeValue;
        let reference = node.nextSibling;
        for (const child of children) { registerOwned(child); node.parentNode.insertBefore(child, reference); ownedNodes.push(child); for (const text of child.nodeType === 3 ? [child] : textNodes(child)) changes.push({ node: text, originalValue: '', writtenValue: text.nodeValue }); }
      }
      if (details) {
        if (slot.tooltip || slot.detail) slot.descriptionElement.parentNode.insertBefore(details, slot.descriptionElement.nextSibling);
        else slot.anchor.parentNode.insertBefore(details, slot.anchor.nextSibling);
      }
      const interaction = slot.buildTooltip ? trackBuildTooltipDetails(slot.anchor, details) : null;
      return { anchor: slot.anchor, changes, details, ownedNodes, identityKey: slot.identityKey,
        ...(interaction ? { tooltipInteraction: interaction } : {}),
        ...(descriptionChange ? { descriptionChange, isCurrent: () => hasWrittenStructure(descriptionChange) } : {}) };
    }

    function applyWeapon(slot, family, mark, marks) {
      const observation = observeWeapon(slot);
      if (!slot || !family || !mark || !Array.isArray(marks) || marks.length < 1
        || !presentationApi.matchesWeaponObservation(mark, observation)
        || marks.filter((row) => row && row.markId === mark.markId).length !== 1) return null;
      const insertParent = slot.headerRegion && slot.headerRegion.parentElement;
      if (!insertParent) return null;
      const existing = insertParent.querySelector(':scope > [' + OWNED_ATTRIBUTE + '="weapon"]');
      if (existing) return null;
      const nativeTitle = slot.titleNode.nodeValue;
      const nativeFamilyName = mark.nativeName;
      const translatedTitle = (mark.name ? replaceUniquePhrase(nativeTitle, nativeFamilyName, mark.name) : null);
      const translatedOutline = (mark.name ? replaceUniquePhrase(slot.outlineTitleNode.nodeValue, nativeFamilyName, mark.name) : null);
      const panel = makeWeaponPanel(document, family, mark);
      const changes = translatedTitle !== null && translatedOutline !== null ? [
        { node: slot.titleNode, originalValue: nativeTitle, writtenValue: translatedTitle },
        { node: slot.outlineTitleNode, originalValue: slot.outlineTitleNode.nodeValue, writtenValue: translatedOutline }
      ] : [];
      for (const change of changes) change.node.nodeValue = change.writtenValue;
      insertParent.insertBefore(panel, slot.headerRegion.nextSibling);
      return { anchor: slot.heading, changes, ownedNodes: [panel], identityKey: slot.identityKey };
    }

    function restore(record, { preserveTooltip = false } = {}) {
      if (!record) return;
      const keepDetails = preserveTooltip && record.tooltipInteraction?.isDetached();
      if (!keepDetails) record.tooltipInteraction?.dispose();
      const descriptionChange = record.descriptionChange;
      // A website rerender owns its replacement nodes. Restore our original
      // ordering only while the installed sequence still belongs to this record.
      if (descriptionChange && hasWrittenStructure(descriptionChange)) {
        descriptionChange.element.replaceChildren(...descriptionChange.originalNodes);
      }
      for (const change of record.changes) {
        if ((change.node.isConnected || record.anchor?.contains?.(change.node))
          && change.node.nodeValue === change.writtenValue) {
          change.node.nodeValue = change.originalValue;
        }
      }
      for (const node of record.ownedNodes || [record.details]) {
        if (keepDetails && node === record.details) continue;
        if (node && node.parentNode) node.parentNode.removeChild(node);
      }
    }

    function createBlessingReader(entries, loadModels) {
      if (!Array.isArray(entries)) throw new TypeError('blessing reader entries must be an array');
      const element = document.createElement('section'); element.setAttribute(OWNED_ATTRIBUTE, 'blessing-reader'); element.className = 'w11-extension-blessing-reader';
      const heading = document.createElement('h2'); heading.textContent = '祝福翻譯閱讀'; element.append(heading);
      const label = document.createElement('label'); label.textContent = '祝福';
      const select = document.createElement('select'); select.setAttribute('aria-label', '祝福'); label.append(select); element.append(label);
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = '選擇祝福'; select.append(placeholder);
      const rows = [...new Map(entries.map(row => [row.id, row])).values()];
      rows.forEach((row, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        const localized = row.name?.zh;
        option.textContent = row.translatedName || (localized && row.name.origin === 'glossary' ? localized + '（非官方譯名）' : localized)
          || row.nativeName || row.name?.en || row.id;
        select.append(option);
      });
      const result = document.createElement('div'); result.setAttribute('data-w11-blessing-result', ''); element.append(result);
      let selection = 0;
      function renderModel(row) {
        if (!row) return;
        const name = document.createElement('h3'); appendMarkedText(name, row.translatedName || row.nativeName, (row.anchoredErrata || []).filter(a => a.field === 'name')); result.append(name);
        if (row.translatedDescription) { const description = document.createElement('p'); description.className = 'w11-extension-blessing-description'; appendMarkedText(description, row.translatedDescription, (row.anchoredErrata || []).filter(a => a.field === 'official')); result.append(description); }
        const details = makeDetails(document, row); if (details) result.append(details);
        const table = makeTierTable(document, row.tierTable); if (table) result.append(table);
        const applicability = document.createElement('p'); applicability.setAttribute('data-w11-blessing-applicability', '');
        applicability.textContent = '適用武器：' + row.applicability.weapons.map(w => w.name + '／' + w.markId).join('、'); result.append(applicability);
      }
      function render() {
        const current = ++selection;
        result.replaceChildren();
        if (select.value === '') return;
        const row = rows[Number(select.value)];
        if (!row) return;
        if (!loadModels) { renderModel(row); return; }
        Promise.resolve().then(() => loadModels(row.path)).then(models => {
          if (current === selection) renderModel(models?.[0]);
        }).catch(() => {});
      }
      select.addEventListener('change', render);
      return Object.freeze({ element, dispose() { selection++; select.removeEventListener('change', render); element.remove(); } });
    }

    function selectedPatchLabel(root = document) {
      return readSelectedPatchLabel(root);
    }

    return Object.freeze({ applySkill, applyWeapon, collectSkillSlots: root => collectSkillSlots(root, isOwned), collectWeaponSlots, createBlessingReader, dismissTooltipDetails, observe, observeWeapon, restore, selectedPatchLabel,
      patchSelectionRegion: (root = document) => patchSelectionRegion(root) });
  }

  return Object.freeze({ createDomAdapter, collectSkillSlots, collectWeaponSlots, readSelectedPatchLabel, patchSelectionRegion, makeWeaponPanel, makeDetails, makeTierTable });
});
