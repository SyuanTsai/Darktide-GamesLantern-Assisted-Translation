(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.W11SharedViewModel = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const UNVERIFIED_LABEL = '（數值未經自動比對）';
  const SECTION_ORDER = Object.freeze([
    ['effect', '效果'], ['conditions', '條件'], ['calculation', '計算'],
    ['notes', '補充'], ['extra', '額外']
  ]);

  function safeText(value) {
    return typeof value === 'string' && value.trim() && !/[{}<>]/.test(value) ? value : null;
  }

  // Audited from Source Data 1.13.4 (schema 1.2.0), not inferred from new input.
  // scripts/diagnostics/numeric-reorder.cjs records the complete token inventory.
  const SKILL_PARAMETER_KEYS = new Set(
    "ability ability_cooldown ability_name active_duration adrenaline ammo ammo_2 ammo_per_stack ammo_return_percent ammo_threshold amount attack_speed attack_speed_increase attack_speed_per_charge attack_speed_reduction backstab_damage base_damage bleed_stacks blinder blinder_stacks blitz_damage blitz_one blitz_three blitz_two block_cost bonus_charge bonus_stacks buff_duration capacitance capacitance_drain capacitance_instant capacitance_keyword capacitance_percent capacitance_shot cd cdr chain_lightning_damage chain_lightning_jump_time_multiplier chance charge_ability_name charge_min charge_three charge_two charges chem_grenade chem_grenade_stacks cleanse_amount cleanse_threshold cleave clip_size combat_ability_cooldown_regen_modifier companion_damage cooldown cooldown_base cooldown_duration cooldown_elite cooldown_max cooldown_reduction cooldown_regen corruption corruption_damage_flat corruption_resistance crit_chance crit_chance_high crit_chance_low crit_damage critical critical_chance critical_strike_chance current_health damage damage_duration damage_far damage_heal damage_increase damage_max damage_modifier damage_near damage_per_stack damage_red damage_reduction damage_resistance damage_resistance_post damage_taken damage_taken_multiplier damage_vs_stagger damage_vs_suppressed default default_talent dependency distance dodge dodge_cooldown_reset_modifier dodge_distance_modifier dodge_duration dodge_linger_time dodge_modifier dodge_speed_multiplier dog_damage dr duration duration_after duration_extend duration_increase duration_max duration_previous duration_two elite_special_stack elite_stacks explosion_radius extra_consecutive_dodges far_range finesse_damage finesse_damage_per_stack finesse_modifier_bonus fire_rate fire_rate_increased first_pulse first_threshold flamer_talent flat_toughness focus forceful_name frag_damage frag_grenade frag_time frenzy frenzy_duration grenade_blitz_name grenade_time health health_segment heavy_stacks heavy_toughness high_stacks hits icd impact increased_cleave increased_crit_chance increased_duration instant_toughness interval krak krak_grenade krak_time limit linger_duration low_charges low_stack low_stacks malfunction_duration max max_ammo max_arcs max_capacitance max_charges max_cleave max_cooldown max_damage max_health max_melee_damage max_peril max_ranged_damage max_stacks max_targets max_toughness max_wounds medicae_talent melee_attack_speed melee_damage melee_duration melee_impact melee_power melee_stacks melee_strength melee_toughness min_damage min_stacks min_targets missile_launcher missile_launcher_stacks monster monster_count more_damage more_stacks more_toughness move_speed move_speed_duration movement_reduction movement_speed movement_speed_modifier multi_hit multiplier new_stacks non_warp_damage normal_stacks num_arcs num_charges num_enemies num_grenades num_kills num_stab number nuncio_name ogryn ogryn_stacks old_talent_name on_crit other overload_damage overload_radius percent percentage perfect_toughness peril_reduction power power_heavy power_level power_light proc_chance proc_chance_after proc_chance_before punk_rage push_impact_modifier push_strength radius radius_modifier rage_duration_extend rage_duration_extend_elites rage_duration_max rage_duration_max_upgrade range range_far range_near ranged_attack_speed ranged_cleave ranged_close ranged_crit_chance ranged_damage ranged_duration ranged_far ranged_stacks ranged_strength recharge recoil recoil_modifier recoil_reduction redline_stack reduced_move_penalty reduction refresh_duration regen relic_name reload_percent reload_speed removed_stacks rending rending_multiplier resistance restore restore_toxined revive_speed second second_pulse second_threshold secondary_damage secondary_time seconds self_toughness shock_mine_name short_duration smite_attack_speed smite_chance smite_cost smite_damage smoke smoke_grenade smoke_time soul_amount soul_chance special_proc_chance speed spread spread_reduction sprint_cost sprint_movement_speed sprint_speed stack stacks stacks_after stacks_previous stagger stamina stamina_cd stamina_cost_multiplier stamina_delay stamina_max stamina_per_shot stamina_reduction stance_name stealth_name stimm stimm_field strength suppression sway_reduction talent talent_name talent_old tdr tdr_per_charge third_threshold threat threat_multiplier threshold throwing_knives_cost throwing_knives_new_damage throwing_knives_old_damage time time_shock_mine total_corruption_heal toughness toughness_amount toughness_bonus toughness_cd toughness_damage_reduction toughness_damage_taken_modifier toughness_elites toughness_flat toughness_max toughness_modifier toughness_multiplier toughness_over_time toughness_per_charge toughness_per_hit toughness_per_second toughness_percent toughness_percent_improved toughness_reduction toughness_regen toughness_regen_rate_modifier toughness_reload toughness_replenish toughness_replenish_modifier toughness_replenish_multiplier toughness_share toughness_small tougness toxic_reduction toxin toxin_stacks vent vent_speed venting warp_charge warp_charge_amount warp_charge_block_cost warp_charge_cost warp_charge_percent warp_charge_percentage warp_charge_reduction warp_damage warp_generation warpcharge_vent warpfire_stacks weakspot weakspot_damage weakspot_hits weakspot_stacks wield_speed zero zero_capacitance zero_charges".split(' ')
  );

  function resolveSkillDescription(item, documents = null, skillNames = null) {
    const params = item?.values?.params || {};
    const names = documents ? [...(skillNames || documents.skills.items), ...documents.terms.items] : [];
    function namedParameter(value) {
      const references = value.startsWith('loc_') ? names.filter(row => (row.sourceNameKey ?? row.source?.text?.keys?.name) === value)
        : names.filter(row => row.name.en === value);
      if (references.length !== 1) return { reason: references.length ? 'ambiguous-name-parameter' : 'name-parameter-not-found' };
      const reference = references[0], en = safeText(reference.name.en), zh = safeText(reference.name.zh);
      if (!en || !zh) return { reason: 'unsafe-name-parameter' };
      if (names.filter(row => row.name.en === en).length !== 1) return { reason: 'ambiguous-name-parameter' };
      return { en, zh };
    }
    function parse(template, locale) {
      if (typeof template !== 'string') return { reason: 'missing-template' };
      const parts = [], occurrences = [];
      const token = /\{([a-z0-9_]+):%s\}/g;
      let last = 0, match;
      while ((match = token.exec(template))) {
        const literal = template.slice(last, match.index);
        if (/[{}]/.test(literal) || !SKILL_PARAMETER_KEYS.has(match[1])) return { reason: 'unsupported-token' };
        if (!Object.hasOwn(params, match[1])) return { reason: 'missing-parameter' };
        const param = params[match[1]];
        if (!param || typeof param !== 'object') return { reason: 'missing-parameter' };
        if (param.unknown) return { reason: 'unknown-parameter' };
        if (Array.isArray(param.value)) return { reason: 'multiple-values' };
        let name = null;
        if (typeof param.value === 'string' && documents && param.unit === undefined) {
          name = namedParameter(param.value);
          if (name.reason) return name;
        }
        if (!name && (typeof param.value !== 'number' || !Number.isFinite(param.value)
          || (param.unit !== undefined && param.unit !== 'percent'))) return { reason: 'uncertain-format' };
        // Only percent adds a symbol. Other suffixes (e.g. s / 秒) are literal
        // template fragments, so their exact position is preserved and verified.
        const display = name ? name[locale] : String(param.value) + (param.unit === 'percent' ? '%' : '');
        parts.push(literal);
        occurrences.push({ key: match[1], occurrence: occurrences.length, display, unit: param.unit || '',
          positive: !name && param.value > 0, ...(name ? { kind: 'name' } : {}) });
        last = token.lastIndex;
      }
      const tail = template.slice(last);
      if (/[{}]/.test(tail)) return { reason: 'unsupported-token' };
      parts.push(tail);
      const text = parts.map((part, index) => part + (occurrences[index]?.display || '')).join('');
      return safeText(text) ? { text, parts, params: occurrences } : { reason: 'unsafe-text' };
    }
    const english = parse(item?.official?.en, 'en'), chinese = parse(item?.official?.zh, 'zh');
    if (english.reason || chinese.reason) return { status: 'untranslatable', reason: english.reason || chinese.reason };
    const keys = result => result.params.map(p => p.key).sort();
    if (JSON.stringify(keys(english)) !== JSON.stringify(keys(chinese))) return { status: 'untranslatable', reason: 'parameter-multiset-mismatch' };
    const enParagraphs = item.official.en.split('\n\n'), zhParagraphs = item.official.zh.split('\n\n');
    if (enParagraphs.length !== zhParagraphs.length) return { status: 'untranslatable', reason: 'paragraph-count-mismatch' };
    const paragraphs = enParagraphs.map((en, index) => ({ english: parse(en, 'en'), chinese: parse(zhParagraphs[index], 'zh') }));
    if (paragraphs.some(row => row.english.reason || row.chinese.reason)) return { status: 'untranslatable', reason: 'unsafe-paragraph' };
    if (paragraphs.some(row => JSON.stringify(keys(row.english)) !== JSON.stringify(keys(row.chinese)))) {
      return { status: 'untranslatable', reason: 'paragraph-parameter-mismatch' };
    }
    return { status: 'resolved', english, chinese, paragraphs };
  }

  function matchesParameterDisplay(parameter, observed) {
    return observed === parameter.display || (parameter.positive && observed === '+' + parameter.display);
  }

  function matchesResolvedSkillDescription(resolution, observed) {
    if (resolution?.status !== 'resolved' || typeof observed !== 'string') return false;
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const { english } = resolution;
    const pattern = english.parts.map((literal, index) => escape(literal.replace(/\s+/g, ' '))
      + (english.params[index] ? (english.params[index].positive ? '\\+?' : '') + escape(english.params[index].display) : '')).join('').trim();
    return new RegExp('^' + pattern + '$').test(observed.replace(/\s+/g, ' ').trim());
  }

  function localizedName(item) {
    const text = safeText(item.name.zh);
    return text ? text + (item.name.origin === 'glossary' ? '（非官方譯名）' : '') : null;
  }

  function parameters(params) {
    return Object.entries(params || {}).map(([key, param]) => ({
      key,
      value: param.unknown ? '原始碼未公開'
        : Array.isArray(param.value) ? param.value.map(value => value === null ? '原始碼未公開' : String(value)).join('、')
          : String(param.value),
      unit: param.unit || ''
    }));
  }

  function locateErratum(item, erratum) {
    const a = erratum?.anchor;
    if (a?.field === 'displayParameter' || (a?.itemId && a.itemId !== item?.id)) return null;
    const text = a && item?.[a.field]?.[a.locale];
    if (typeof text !== 'string' || typeof a.text !== 'string' || !a.text || !Number.isInteger(a.occurrence) || a.occurrence < 1) return null;
    let start = -1, next = 0;
    for (let i = 0; i < a.occurrence; i += 1) {
      start = text.indexOf(a.text, next);
      if (start < 0) return null;
      next = start + 1;
    }
    return { field: a.field, locale: a.locale, start, end: start + a.text.length };
  }

  function projectWeaponCurves(item) {
    const result = (item.values.curves || []).flatMap(c => {
      const stat = item.values.bars.flatMap(b => b.stats).find(s => s.curveId === c.id);
      const label = stat?.name.zh || stat?.name.en || '';
      if (c.interpolation === 'unknown') return [{ label, unavailable: true }];
      if (!c.knots.every(k => k.output !== null && (!Array.isArray(k.output) || k.output.length > 0))) return [];
      return [{ label, knots: c.knots, inputUnit: c.input.unit, outputUnit: c.outputUnit || '' }];
    });
    return result.length ? result : null;
  }

  function projectWeaponAttackCombos(item) {
    const result = (item.values.attackCombos || []).filter(c => c.steps.length > 0).map(c => { const label = c.kind === 'light' ? '輕擊連段' : '重擊連段'; return c.unknown ? { label, unavailable: true } : { label, steps: c.steps.map(s => ({ label: s.name.zh || s.name.en || '', kind: c.kind })) }; });
    return result.length ? result : null;
  }

  // Called only at the presentation boundary with a spec1-validated document set.
  function projectItem(item, documents, { resolveDescription = false, skillNames = null } = {}) {
    const descriptionResolution = resolveDescription ? resolveSkillDescription(item, documents, skillNames) : null;
    const hasTemplate = /[{}]/.test(item.official.en || '') || /[{}]/.test(item.official.zh || '');
    const translatedName = localizedName(item), translatedDescription = resolveDescription && hasTemplate
      ? (descriptionResolution.status === 'resolved' ? descriptionResolution.chinese.text : null) : safeText(item.official.zh);
    const anchoredErrata = [], errata = [];
    for (const e of item.errata.filter(row => row.locale === 'zh')) {
      const location = locateErratum(item, e);
      // A text erratum replaces wording, so it shows the corrected text instead of an official → corrected swap.
      // An unverified text erratum is a community claim not checked against source, so its wording carries a visible label.
      const corrected = e.kind === 'text' && e.verification === 'unverified' ? e.corrected + UNVERIFIED_LABEL : e.corrected;
      const fallback = e.kind === 'text' ? corrected : e.official + ' → ' + e.corrected;
      if (location && !(resolveDescription && hasTemplate && location.field === 'official') && location.locale === 'zh' && (location.field === 'name' ? translatedName : translatedDescription)
        && !anchoredErrata.some(a => a.field === location.field && a.start < location.end && location.start < a.end)) anchoredErrata.push({ ...location, corrected, fallback });
      else errata.push(fallback);
    }
    return {
      id: item.id,
      entityRef: { recordId: item.id },
      aliases: item.aliases?.gameslantern || null,
      nativeName: item.name.en,
      nativeDescription: item.official.en,
      translatedName, translatedDescription,
      ...(resolveDescription ? { descriptionResolution } : {}),
      translationParams: {},
      detailSections: SECTION_ORDER.filter(([key]) => item.explanation[key].trim())
        .map(([key, heading]) => ({ sectionId: key, heading, items: [item.explanation[key]] })),
      errata, anchoredErrata,
      terms: documents.terms.items.filter(term => term.values.refs.includes(item.id) && localizedName(term))
        .map(term => {
          const label = localizedName(term);
          const contextKey = term.values.context;
          return {
            label, definition: term.explanation.effect, contextKey, termRef: { recordId: term.id },
            text: label + (contextKey ? '（' + contextKey + '）' : '') + '：' + term.explanation.effect
          };
        }),
      params: parameters(item.values.params)
    };
  }

  return Object.freeze({ SECTION_ORDER, safeText, localizedName, parameters, projectItem, resolveSkillDescription,
    matchesParameterDisplay, matchesResolvedSkillDescription,
    locateErratum, projectWeaponCurves, projectWeaponAttackCombos });
});
