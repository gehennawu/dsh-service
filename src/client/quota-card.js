    // 远端额度可视化与卡片 UI（峰谷时段、QuotaRing、QuotaBigFuelGauge、
    // OverviewQuotaSnapshot、RemoteQuotaCard、QuotaSection）：正文自 src/client/apply.js
    // 整段迁出为工厂作用域分片，清单见 scripts/client-source.mjs。
    function createQuotaCardUi({
      serviceTimer, rpcCall, useTranslation, useFeatures, useRefreshFeedback,
      currentUiLocale, getModelDirectories,
      SvcPageHeader, SvcSectionHeader, SVC_TAB_PANEL_STYLE,
      controlGlyph, customizeGridGlyph, refreshButtonNode, overviewLinkButton,
      cardRowWidths, gridDragProps, releaseDragCapture, deferOverview,
      formatLocalDateTime, formatLocalDateTimeWithWeekday,
      QUOTA_KIND_OPTIONS, acquireQuotaLoop, applyQuotaCardOrder, commitQuotaCards,
      computeBalanceGaugeState, ensureQuotaCardsSynced, fetchQuotaSnapshot,
      formatClockTime, formatShortDate, humanizeDuration, quotaExtractBalance,
      quotaWindowDisplayLabel, quotaWindowPartsText, quotaWindowValueText,
      readQuotaCardHidden, readQuotaCardOrder, readQuotaCardSpans, releaseQuotaLoop,
      resetQuotaCards, resolveBalanceBaseline, setManualBalanceBaseline, subscribeQuotaCards,
    }) {
      const { useState, useEffect, useRef } = React
      // 额度页「设置每日模型量」入口（油表分母编辑器）的展示开关。
      // 2026-10-18 用户要求暂时下线：先按默认分母观察几天，确认油表口径无误后再恢复。
      // **恢复 = 改 true**；宿主侧 RPC `quota-realm-caps`、配置区块 `realmCaps` 与快照下发
      // 全部保留不动，所以恢复时只需翻这一个开关（无数据迁移、无宿主改动）。
      const QUOTA_REALM_CAP_EDITOR_VISIBLE = false

      // ─── 峰谷时段（v0.25 deepseek，v1.3.1 起扩表到 zai-coding-cn）─────────────
      // 各家计费口径同族：非高峰时段按高峰价格的一半计/抵扣。北京时间固定 UTC+8 无夏令时：
      // nowMs 平移 8h 后读 UTC 字段即得。segments = 高峰分钟区间（当日分钟数，北京零点起算），
      // 仅周一至周五生效；两家周六日全天空闲。captionKey 指向各自的规则说明词典键。
      // 用 null 原型表防 kind 撞上 Object.prototype 键名（constructor 等）。
      //
      // holidays：**是否为该 kind 叠加「中国法定节假日全天算空闲」**。只有 DeepSeek 官方定价页
      // 有此口径（脚注：北京时间周一至周五「不含中国法定节假日」9:00-12:00、14:00-18:00 为高峰）；
      // 智谱 GLM Coding Plan 的官方口径只看星期（每周一至周五 14:00-18:00），**不得**跟着变。
      // 调休上班的周末仍算空闲是两家共同的既有行为：判定从不查「工作日」概念，只在周一至周五
      // 里剔除法定节假日，故本次唯一增量是「工作日里的假期整天转空闲」，不存在反向案例。
      const QUOTA_PEAK_SCHEDULES = Object.assign(Object.create(null), {
        // DeepSeek 开放平台：高峰 = 9:00–12:00、14:00–18:00，**不含中国法定节假日**（官方定价页）。
        deepseek: { segments: [[540, 720], [840, 1080]], captionKey: 'quota.peak.caption', holidays: true },
        // 智谱 GLM Coding Plan：高峰 = 14:00–18:00（官方套餐概览：非高峰时段模型调用按基础积分的 50% 抵扣）。
        'zai-coding-cn': { segments: [[840, 1080]], captionKey: 'quota.peak.caption.zai', holidays: false },
      })
      const QUOTA_PEAK_COLOR = '#f0952f'
      const QUOTA_PEAK_IDLE_COLOR = 'var(--dsw-alias-state-success-primary)'
      const QUOTA_PEAK_TICK_MS = 30000
      // 换挡倒计时用数字钟时刻（formatBeijingClockTime），无 boundary 类词典键。
      // 色带无外部刻度：只画两段——当前时段剩余 + 下一个相反时段（可跨天，用户点名隐藏
      // 过去时间），左缘细标线即当前时刻，段内短词「忙时/闲时」过窄自动隐藏。
      function beijingCivilParts(nowMs) {
        const shifted = new Date(nowMs + 8 * 3600 * 1000)
        return { dayIndex: shifted.getUTCDay(), minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() }
      }
      // 峰谷扫描的最大天数：**由数据覆盖范围推导**而不是固定魔法数——长假可达 9 天
      // （2026 春节 2/15–2/23），旧的「扫 7 天必然覆盖」不变量在有节假日维度后不再成立，
      // 会让 flips 为空、倒计时整块不渲染（静默缺失）。生成表里最晚覆盖年份的年末
      // + 元旦高峰边界所需天数，并保证退化为纯星期判定时仍 ≥ 8（覆盖「周五最后一个
      // 边界点后下个翻转在周一」）。
      const QUOTA_PEAK_SCAN_DAYS = (() => {
        let latest = 0
        const years = Array.isArray(HOLIDAY_DATA?.years) ? HOLIDAY_DATA.years : []
        for (const year of years) {
          const value = Number(year)
          if (Number.isFinite(value) && value > latest) latest = value
        }
        if (latest === 0) return 8
        // 覆盖年全年 + 跨年到下一个元旦高峰边界（约 8 天）留足余量。
        return Math.max(8, Math.ceil((new Date(Date.UTC(latest, 11, 31)).getTime() - Date.now()) / 86400000) + 8)
      })()
      // ── 节假日集合：生成表（构建期内联，见 scripts/generate-holidays.mjs），唯一事实源 ──
      // 生成物只含**已由国务院公告确认**的年份。未覆盖年份**不查节假日**（退回纯星期判定）
      // ——静态表空数据必须表现为「没有信息」而不是「没有假期」，否则等于把未知伪装成已知；
      // 降级状态由说明行的附加提示说出来。曾有「月历点选即改」的配置补丁层，已整层取消：
      // 判定只认生成表，不再读任何用户配置（历史遗留的补丁键/配置区块被直接无视）。
      const quotaHolidayYears = new Set(Array.isArray(HOLIDAY_DATA?.years) ? HOLIDAY_DATA.years.map((year) => String(year)) : [])
      const quotaHolidayGenerated = HOLIDAY_DATA?.offDays && typeof HOLIDAY_DATA.offDays === 'object' ? HOLIDAY_DATA.offDays : {}
      /** 北京日历日的 `YYYY-MM-DD`。 */
      function beijingDateKey(nowMs) {
        const shifted = new Date(nowMs + 8 * 3600 * 1000)
        const digits = (value) => String(value).padStart(2, '0')
        return `${shifted.getUTCFullYear()}-${digits(shifted.getUTCMonth() + 1)}-${digits(shifted.getUTCDate())}`
      }
      /** 该北京年是否有节假日数据（生成表覆盖年）。无数据 → 退回纯星期判定，
       * 并由说明行的降级提示把「这是估算」说出来。 */
      function quotaHolidayDataCovers(yearKey) {
        return quotaHolidayYears.has(yearKey)
      }
      /** 该北京日历日是否算放假日（生成表说了算）。 */
      function quotaIsHolidayDate(dateKey) {
        return typeof quotaHolidayGenerated[dateKey] === 'string'
      }
      function quotaIsPeakMinute(schedule, nowMs) {
        const civil = beijingCivilParts(nowMs)
        if (civil.dayIndex === 0 || civil.dayIndex === 6) return false
        // 法定节假日全天算空闲：只在数据覆盖该年时才生效——未覆盖年份退回星期判定，并由
        // 卡片上的降级提示把「这是估算」说出来（绝不静默显示一个可能错的忙/闲）。
        if (schedule.holidays === true) {
          const dateKey = beijingDateKey(nowMs)
          if (quotaHolidayDataCovers(dateKey.slice(0, 4)) && quotaIsHolidayDate(dateKey)) return false
        }
        return schedule.segments.some(([start, end]) => civil.minutesOfDay >= start && civil.minutesOfDay < end)
      }
      /** 从当前时刻起收集前 count 个峰谷切换时刻（毫秒，升序）。
       * 候选翻转点 = 当日高峰边界 + 次日的零点，逐点比较状态是否翻转——周末与法定节假日
       * 没有边界点，其「整段空闲」由零点处的状态比较兜住。扫描上界 QUOTA_PEAK_SCAN_DAYS
       * 覆盖最长假期（9 天），长假期间不会再出现 flips 为空、倒计时整块消失的情形。 */
      function quotaUpcomingFlips(schedule, nowMs, count) {
        const shifted = new Date(nowMs + 8 * 3600 * 1000)
        shifted.setUTCHours(0, 0, 0, 0)
        const beijingDayStart = shifted.getTime() - 8 * 3600 * 1000
        const boundariesPerDay = schedule.segments.flat()
        const flips = []
        let previous = quotaIsPeakMinute(schedule, nowMs)
        for (let dayOffset = 0; dayOffset <= QUOTA_PEAK_SCAN_DAYS && flips.length < count; dayOffset++) {
          const dayStart = beijingDayStart + dayOffset * 86400000
          const candidates = boundariesPerDay.map((minute) => dayStart + minute * 60000)
          candidates.push(dayStart + 86400000)
          for (const candidate of candidates) {
            if (candidate <= nowMs) continue
            const current = quotaIsPeakMinute(schedule, candidate)
            if (current === previous) continue
            flips.push(candidate)
            previous = current
            if (flips.length >= count) return flips
          }
        }
        return flips
      }
      function formatBeijingClockTime(ms) {
        const shifted = new Date(ms + 8 * 3600 * 1000)
        const digits = (value) => String(value).padStart(2, '0')
        return `${digits(shifted.getUTCHours())}:${digits(shifted.getUTCMinutes())}`
      }

      /** 峰谷块显隐判定：kind 命中峰谷时段表且有窗口数据（额度卡与圆环面板共用一处口径）。
       * 返回命中的 schedule（segments + captionKey），未命中返回 null。 */
      function quotaPeakScheduleFor(row, windows) {
        if (Array.isArray(windows) === false || windows.length === 0) return null
        return QUOTA_PEAK_SCHEDULES[row?.kind] ?? null
      }

      /** 峰谷提示块（kind 对应时段表见 QUOTA_PEAK_SCHEDULES，当前 deepseek 与 zai-coding-cn）：
       * 当前状态徽标 + 数字钟换挡倒计时、两段式峰谷色带（橙=高峰、绿=空闲；当前时段剩余 +
       * 下一个相反时段，可跨天）、左缘细标线即当前时刻，规则说明行可选。额度卡与圆环面板共用，
       * 圆环面板窄所以不渲染说明行（showCaption:false）。schedule 必传（由 quotaPeakScheduleFor 判定）。
       * 时刻推进用 serviceTimer 自续链而非 setInterval：测试桩里不会留真实定时器挂住进程，卸载即断链。
       * 说明行在节假日数据未覆盖当前年份时追加一条降级提示——「按工作日估算」必须让用户看见，
       * 否则等于把一次可能算错的忙/闲伪装成确定结论。 */
      function QuotaPeakTimeline({ showCaption, schedule }) {
        const translate = useTranslation()
        // 测试桩的 useState 不调用函数式初始化器，直接传值（多算一次 Date.now 无副作用）。
        const [now, setNow] = useState(Date.now())
        useEffect(() => {
          let disposed = false
          let disposer = null
          const tick = () => {
            if (disposed) return
            disposer = serviceTimer.timeout(() => {
              setNow(Date.now())
              tick()
            }, QUOTA_PEAK_TICK_MS)
          }
          tick()
          return () => {
            disposed = true
            if (disposer !== null && disposer !== undefined) disposer()
          }
        }, [])
        const inPeak = quotaIsPeakMinute(schedule, now)
        const flips = quotaUpcomingFlips(schedule, now, 2)
        const nextFlip = flips[0] ?? null
        const accentColor = inPeak ? QUOTA_PEAK_COLOR : QUOTA_PEAK_IDLE_COLOR
        const stateLabel = translate(inPeak ? 'quota.peak.nowPeak' : 'quota.peak.nowIdle')
        // 降级提示：节假日维度只属于声明了 holidays 的 kind（当前仅 deepseek），且只在数据
        // 覆盖当前北京年时生效；未覆盖年份忙/闲退回纯星期判定，必须说清这是估算。
        // （节假日不做任何专门显示——假期语境只存在于说明行，判定层静默生效。）
        const holidayDateKey = beijingDateKey(now)
        const degraded = schedule.holidays === true && !quotaHolidayDataCovers(holidayDateKey.slice(0, 4))
        // pctOf 复用 /1440 归一：传入「权重占比 ×1440」得到百分比（保留 4 位小数）。
        const pctOf = (minute) => Math.round((minute / 1440) * 1000000) / 10000
        return React.createElement('div', { 'data-testid': 'quota-peak-timeline', style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', minHeight: '16px' } },
            React.createElement('span', {
              'data-testid': 'quota-peak-state',
              'data-in-peak': String(inPeak),
              // nowrap + flexShrink:0：容器过窄时整块折行，绝不把文字挤成一列竖排（用户点名）。
              style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', lineHeight: '15px', color: accentColor, whiteSpace: 'nowrap', flexShrink: 0 },
            },
            React.createElement('span', { style: { width: '6px', height: '6px', ...fullRound('50%'), background: accentColor, flexShrink: 0 } }),
            stateLabel),
            nextFlip !== null ? React.createElement('span', {
              'data-testid': 'quota-peak-next',
              style: { marginLeft: 'auto', fontSize: '11.5px', lineHeight: '15px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            }, translate(inPeak ? 'quota.peak.untilIdle' : 'quota.peak.untilPeak', {
              time: formatBeijingClockTime(nextFlip),
              dur: humanizeDuration(nextFlip - now, translate),
            })) : null),
          React.createElement('div', {
            'data-testid': 'quota-peak-bar',
            style: { position: 'relative', height: '14px', ...fullRound(999), overflow: 'hidden', background: 'var(--dsw-alias-interactive-bg-hover)' },
          },
          // 两段式（用户点名）：第一段 = 当前时段剩余，第二段 = 下一个相反时段（可跨天），
          // 宽度按实际时长比例；段内只标「忙时/闲时」，过窄自动隐藏（精确时刻在倒计时与说明行）。
          (flips.length > 0 ? [
            { peak: inPeak, weight: flips[0] - now },
            ...(flips.length > 1 ? [{ peak: !inPeak, weight: flips[1] - flips[0] }] : []),
          ] : [{ peak: inPeak, weight: 1 }]).map((segment, index, all) => {
            const totalWeight = all.reduce((sum, part) => sum + part.weight, 0)
            const widthPct = pctOf(segment.weight / totalWeight * 1440)
            return React.createElement('span', {
              key: index,
              'data-testid': `quota-peak-segment-${index}`,
              'data-peak': String(segment.peak),
              style: { position: 'absolute', top: 0, bottom: 0, left: `${index === 0 ? 0 : pctOf(all[0].weight / totalWeight * 1440)}%`, width: `${widthPct}%`, background: segment.peak ? QUOTA_PEAK_COLOR : QUOTA_PEAK_IDLE_COLOR, overflow: 'hidden' },
            },
            widthPct >= 11 ? React.createElement('span', { style: { position: 'absolute', inset: 0, textAlign: 'center', fontSize: '10.5px', lineHeight: '14px', fontWeight: 600, color: 'var(--dsh-svc-text)', background: 'color-mix(in srgb,var(--dsh-svc-card-bg) 72%, transparent)' } }, translate(segment.peak ? 'quota.peak.tag.peak' : 'quota.peak.tag.idle')) : null)
          }),
          // 左缘细标线即「当前」时刻（原移动圆点在 now 起点域下恒在左缘，退化为标线）。
          React.createElement('span', {
            'data-testid': 'quota-peak-now',
            style: { position: 'absolute', top: 0, bottom: 0, left: 0, width: '3px', borderRadius: '3px', background: 'var(--dsw-specific-menu)' },
          })),
          showCaption === true ? React.createElement('details', { style: { marginTop: '1px', fontSize: '11.5px', lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' } },
            React.createElement('summary', { className: 'dshsvc-rate-summary', style: { cursor: 'pointer', alignContent: 'center' } }, translate('quota.peak.rules')),
            React.createElement('div', { 'data-testid': 'quota-peak-caption', style: { marginTop: '3px' } }, translate(schedule.captionKey))) : null,
          showCaption === true && degraded ? React.createElement('div', {
            'data-testid': 'quota-peak-caption-degraded',
            style: { fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)', marginTop: '2px' },
          }, translate('quota.peak.caption.degraded', { year: holidayDateKey.slice(0, 4) })) : null)
      }

      /**
       * 手录重置卡的到期时刻（毫秒）：与宿主 `resetCardExpiryMs` 同口径——
       * 带时刻的串按真实时刻；纯日期（`YYYY-MM-DD`）顺延到当日 23:59:59.999（当天仍有效）；
       * 缺失/无法解析 → null（永不过期）。
       */
      function resetCardExpiryMs(expiresAt) {
        if (typeof expiresAt !== 'string') return null
        const raw = expiresAt.trim()
        if (raw === '') return null
        // 纯日期必须取浏览器本地日末，不能用 UTC 零点加 24h（DST 日可能只有 23/25 小时）。
        const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999` : raw)
        return Number.isFinite(parsed) ? parsed : null
      }

      /** 手录重置卡的统一文案与过期态：卡片行与圆环面板共用。v0.20 起免次数。 */
      function resetCardContent(card, translate) {
        const rawExpiry = typeof card.expiresAt === 'string' && card.expiresAt.trim() !== '' ? card.expiresAt.trim() : ''
        const at = resetCardExpiryMs(rawExpiry)
        const expired = at !== null && at < Date.now()
        let expiryPart = ''
        if (rawExpiry !== '') {
          let shown = rawExpiry
          if (at !== null) {
            shown = rawExpiry.length > 10 ? `${formatShortDate(at)} ${formatClockTime(at)}` : formatShortDate(at)
            shown = expired
              ? `${shown} ${translate('quota.resetCard.expired')}`
              : translate('quota.resetCard.expires', { date: shown })
          }
          expiryPart = shown
        }
        const labelSuffix = typeof card.label === 'string' && card.label !== '' ? ` · ${card.label}` : ''
        return {
          expired,
          title: `${translate('quota.resetCard.title')}${labelSuffix}`,
          expiry: expiryPart,
          // 重置卡是「类别」不是「状态」：图标染成绿色提示这是重置卡（视觉锚点），
          // 文字保持中性可读；过期时图标随行文字一起转警示色。用令牌而非硬编码绿色，
          // 深色模式自动跟随。
          iconColor: expired ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)',
          textColor: expired ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)',
        }
      }
      /**
       * 重置卡排序：**最近要到期的排最前**。未过期且能解析出时刻的按升序在前；
       * 已过期 / 无到期时刻的排到末尾（各自内部保持原序，稳定）。「只显示最近一张」即取首个。
       */
      function orderResetCardsByNearest(resetCards, now = Date.now()) {
        const list = Array.isArray(resetCards) ? resetCards : []
        return list
          .map((card, index) => {
            const at = resetCardExpiryMs(card?.expiresAt)
            return { card, index, key: at !== null && at >= now ? at : Number.POSITIVE_INFINITY }
          })
          .sort((a, b) => (a.key - b.key) || (a.index - b.index))
          .map((entry) => entry.card)
      }

      /**
       * 重置卡按账号归组（两处面板共用）：provider 级（无 account）归一组，账号级各归一组。
       * 组序：provider 级在前，账号按首次出现序。组内按「最近要到期」排序。
       */
      function groupResetCards(resetCards, now = Date.now()) {
        if (!Array.isArray(resetCards) || resetCards.length === 0) return []
        const groups = []
        const indexByKey = new Map()
        for (const card of resetCards) {
          const account = typeof card?.account === 'string' ? card.account.trim() : ''
          const key = account === '' ? '\u0000provider' : account
          let slot = indexByKey.get(key)
          if (slot === undefined) {
            slot = groups.length
            indexByKey.set(key, slot)
            groups.push({ account, cards: [] })
          }
          groups[slot].cards.push(card)
        }
        for (const group of groups) group.cards = orderResetCardsByNearest(group.cards, now)
        return groups
      }

      function quotaErrorMessage(code, translate) {
        const key = `quota.error.${code}`
        const text = translate(key)
        return text === key ? translate('quota.error.unknown') : text
      }
      /**
       * 统一错误行（v1.5.2）：稳定错误码查词典取主文案，`http-status:401` 这类后缀状态码、
       * 宿主下发的渠道事实（多候选链的失败端点 / CPA 的失败账号）与上游原话统一按
       * 「主文案 (HTTP 401 · api.z.ai · 账号 · 上游原话)」拼装，末尾附自动重试时刻。
       * 额度卡与圆环面板共用这一处，渠道之间不再各写一套提示。
       * `manualOnly`（确定性失败已转手动）：自动重试已停，末尾改报「自动重试已暂停」——
       * 此时宿主不会到点自动打上游，再显示「{time} 后可重试」就是假承诺。
       */
      function quotaErrorLine(row, translate) {
        const code = typeof row?.errorCode === 'string' ? row.errorCode : ''
        const colon = code.indexOf(':')
        const family = colon === -1 ? code : code.slice(0, colon)
        const status = colon === -1 ? '' : code.slice(colon + 1)
        const facts = [
          /^\d{3}$/.test(status) ? `HTTP ${status}` : undefined,
          typeof row?.errorEndpoint === 'string' && row.errorEndpoint !== '' ? row.errorEndpoint : undefined,
          typeof row?.errorAccount === 'string' && row.errorAccount !== '' ? row.errorAccount : undefined,
          typeof row?.errorDetail === 'string' && row.errorDetail !== '' ? row.errorDetail : undefined,
        ].filter((part) => part !== undefined)
        const retrySuffix = row?.manualOnly === true
          ? ` · ${translate('quota.manualOnly')}`
          : typeof row?.nextAllowedAt === 'number' && row.nextAllowedAt > Date.now()
            ? ` · ${translate('quota.retryAt', { time: formatClockTime(row.nextAllowedAt) })}`
            : ''
        return `${quotaErrorMessage(family, translate)}${facts.length > 0 ? ` (${facts.join(' · ')})` : ''}${retrySuffix}`
      }
      /** 弹窗/卡片共用的横向进度条。默认已用口径（≥80% 警黄）；remaining 口径数值即剩余%，≤20% 才警黄。 */
      function quotaBar(testId, percent, height, remainingBasis) {
        const warning = remainingBasis === true ? percent <= 20 : percent >= 80
        return React.createElement('div', {
          'data-testid': testId,
          style: { height, ...fullRound(999), background: 'var(--dsw-alias-interactive-bg-hover)', overflow: 'hidden' },
        },
        React.createElement('div', {
          style: { height: '100%', width: `${Math.max(0, Math.min(100, percent))}%`, ...fullRound(999), background: warning ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)' },
        }))
      }
      /** 窗口行的统一渲染，圆环面板与额度卡共用（此前两处各写一份，配色/倒计时格式容易漂移）：
       * 百分比窗口三段式（标签+百分比 / 独立进度条 / 重置倒计时单独一行）；文本窗口（余额类）单行。
       * testid 约定：面板 quota-text|quota-window-bar|quota-reset-<id>；卡片 quota-card-window|bar|text|reset-<provider>-<id>。 */
      function renderQuotaWindowRow(window, translate, provider, showBasis = false, alignAccount = false) {
        const inCard = provider !== null && provider !== undefined
        // 标签可能很长（cliproxy 是「账号 · 窗口名」两段式）：标签溢出省略，百分比整体不换行、不被挤压。
        const labelText = quotaWindowDisplayLabel(window, translate)
        const labelStyle = inCard ? { minWidth: 0, fontSize: '12.5px', fontWeight: 600, overflowWrap: 'anywhere' } : { color: 'var(--dsw-alias-label-secondary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
        const valueStyle = { color: 'var(--dsw-alias-label-primary)', fontWeight: 550, fontVariantNumeric: 'tabular-nums', whiteSpace: inCard ? 'normal' : 'nowrap', flexShrink: inCard ? 1 : 0, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'end', fontSize: inCard ? '12.5px' : undefined }
        const basisLabel = showBasis ? translate(window.remaining ? 'quota.panel.remaining' : 'quota.panel.used') : ''
        // 重置倒计时（两种窗口共用）：文本窗也可能是周期性的（如订阅套餐的计费周期结束），
        // 早退会让 resetsAt 静默丢失，故与百分比窗走同一段渲染。
        let resetNode = null
        if (typeof window.resetsAt === 'string') {
          const at = Date.parse(window.resetsAt)
          const now = Date.now()
          if (Number.isFinite(at) && at > now) {
            const remaining = at - now
            const countdown = remaining < 60000
              ? translate('quota.resetImminent')
              : translate('quota.resetIn', { time: humanizeDuration(remaining, translate) })
            resetNode = React.createElement('div', {
              'data-testid': inCard ? `quota-card-reset-${provider}-${window.id}` : `quota-reset-${window.id}`,
              title: formatLocalDateTimeWithWeekday(at),
              style: { fontSize: '11px', lineHeight: '14px', color: 'var(--dsw-alias-label-tertiary)' },
            }, countdown)
          }
        }
        // 文本窗口：单值 text（余额/套餐名）或 parts 多段汇总（Workbuddy 网关的账号/区域用量）。
        const partsText = typeof window.text === 'string' ? null : quotaWindowPartsText(window, translate)
        if (typeof window.text === 'string' || partsText !== null) {
          return React.createElement('div', {
            key: window.id,
            ...(inCard ? { 'data-testid': `quota-card-window-${provider}-${window.id}`, style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } } : {}),
          },
          React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '10px', fontSize: '12px', lineHeight: '17px' } },
            React.createElement('span', { style: labelStyle, title: labelText }, labelText),
            React.createElement('span', {
              'data-testid': inCard ? `quota-card-text-${provider}-${window.id}` : `quota-text-${window.id}`,
              style: valueStyle,
            }, typeof window.text === 'string' ? window.text : partsText)),
          resetNode)
        }
        const account = alignAccount ? quotaAccountName(window.label) : ''
        const period = account ? quotaWindowDisplayLabel({ ...window, label: '' }, translate) : labelText
        return React.createElement('div', {
          key: window.id,
          className: inCard ? 'dshsvc-quota-window' : undefined,
          ...(inCard ? { 'data-testid': `quota-card-window-${provider}-${window.id}`, style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } } : {}),
        },
        React.createElement('div', { 'data-value': window.percent, ...(inCard
          ? { className: account ? 'dshsvc-quota-line dshsvc-cpa-line' : 'dshsvc-quota-line', 'data-model-label': account && windowFamily(window) !== 'codex' ? '' : undefined }
          : { style: { display: 'flex', flexWrap: 'nowrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '2px 8px', fontSize: '12px', lineHeight: '17px' } }) },
          account ? React.createElement('span', { className: 'dshsvc-cpa-account', title: account }, account) : null,
          account
            ? React.createElement('span', { style: labelStyle, title: labelText }, React.createElement('span', { className: 'dshsvc-cpa-separator' }, ' · '), period)
            : React.createElement('span', { style: labelStyle, title: labelText }, labelText),
          inCard ? resetNode : null,
          // stale（v1.3.1）：cliproxy 实时 api-call 失败时回退的 auth-files 快照窗口，宿主打标——
          // 没有徽标时缓存值与实时值在面板上不可区分，正是「额度一直停在昨天」观感的来源。
          React.createElement('span', { className: inCard ? 'dshsvc-quota-reading' : undefined, style: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, maxWidth: '100%', marginInlineStart: inCard ? 'auto' : undefined } },
            // 已用/剩余口径：标签单独一列，百分比进固定宽度槽并右对齐，短数值（3%）用空位补齐，
            // 使各行「已用」起点与百分比右缘同时对齐；百分比后只有文字时（圆环面板）保持原排版。
            React.createElement('span', { style: showBasis ? Object.assign({}, valueStyle, { display: 'inline-flex', alignItems: 'baseline' }) : valueStyle },
              showBasis ? React.createElement('span', { style: { flexShrink: 0, whiteSpace: 'pre' } }, `${basisLabel} `) : null,
              showBasis
                ? React.createElement('span', { style: { display: 'inline-block', minWidth: '5.5ch', textAlign: 'end', fontVariantNumeric: 'tabular-nums' } }, quotaWindowValueText(window))
                : quotaWindowValueText(window)),
            window.stale === true
              ? React.createElement('span', {
                  'data-testid': inCard ? `quota-card-stale-${provider}-${window.id}` : `quota-stale-${window.id}`,
                  title: translate('quota.window.staleTip'),
                  style: svcBadgeStyle('warning'),
                }, translate('quota.window.stale'))
              : null)),
        quotaBar(inCard ? `quota-card-bar-${provider}-${window.id}` : `quota-window-bar-${window.id}`, window.percent, inCard ? '5px' : '4px', window.remaining === true),
        inCard ? null : resetNode)
      }

      // v0.21.1 圆环弹窗窄视口居中：宿主事实（别再翻外壳源码）——composer 工具行容器带
      // container-type:inline-size（布局包含：fixed 后代的 containing block 是它而非视口），
      // 外层会话滚动体又是 overflow:hidden auto，挂在 conversation.input.right 的弹层在手机上
      // 必然被裁一半，CSS 覆盖救不了。唯一可靠解法是 portal 到 document.body 后 fixed 视口居中。
      // react-dom 在平台 seed 表内（官方附件插件同源用 createPortal），老外壳可能缺席：
      // 惰性尝试，拿不到就回落原锚定弹层（与 modelDirectories 同款可选依赖哲学）。
      let quotaCreatePortal = null
      try {
        const reactDom = require('react-dom')
        if (reactDom !== null && reactDom !== undefined && typeof reactDom.createPortal === 'function') {
          quotaCreatePortal = reactDom.createPortal
        }
      } catch (_) {
        quotaCreatePortal = null
      }

      /** 移动视口判定：与 v0.30 整体适配共用 1023px 断点；matchMedia 优先，
       * 缺席时 innerWidth 兜底。无 window（SSR/测试）一律宽视口，维持圆环上方锚定。 */
      function quotaNarrowViewport() {
        if (typeof window === 'undefined' || window === null) return false
        if (typeof window.matchMedia === 'function') {
          const query = window.matchMedia('(max-width: 1023px)')
          return typeof query.matches === 'boolean' ? query.matches : false
        }
        return typeof window.innerWidth === 'number' && window.innerWidth <= 1023
      }

      /** 从模型名称推断上游产品家族（CPA 多账号适配路由）：
       * - claude / gpt-oss -> 'claude'
       * - gemini -> 'gemini'
       * - codex / gpt / chatgpt / o1 / o3 -> 'codex' */
      function inferModelFamily(modelId) {
        if (typeof modelId !== 'string' || modelId.trim() === '') return null
        const m = modelId.trim().toLowerCase()
        if (m.includes('claude') || m.includes('gpt-oss')) return 'claude'
        if (m.includes('gemini')) return 'gemini'
        if (m.includes('codex') || m.includes('gpt') || m.includes('chatgpt') || /(?:^|[-_/])o[134](?:[-_/]|$)/.test(m)) return 'codex'
        return null
      }

      /** 模型 id 的区域前缀：中转网关用 `<realm>:<model>`（如 `cn:deepseek-v4.1-flash`）标记走哪个区域。
       * 圆环据此挑「当前模型所在区域」的油表——否则跨区域渠道里 100% 的 global 会一直压过正在用的 cn。
       * 只解析前缀、不猜内容；没有前缀返回 null（回退到「最紧窗口」口径，老行为不变）。 */
      function inferModelRealm(modelId) {
        if (typeof modelId !== 'string') return null
        const match = modelId.trim().match(/^([A-Za-z][A-Za-z0-9_-]{0,31})\s*[:/]/)
        return match === null ? null : match[1].toLowerCase()
      }

      const CPA_FAMILIES = ['gemini', 'claude', 'codex']

      function windowFamily(window) {
        const key = String(window?.kindKey ? window.kindKey : (window?.id ?? '')).toLowerCase()
        if (key.includes('gemini')) return 'gemini'
        if (key.includes('claude') || key.includes('gpt-oss')) return 'claude'
        if (key.includes('codex') || key.includes('chatgpt')) return 'codex'
        return 'other'
      }

      function windowMatchesFamily(window, family) {
        if (!family) return true
        return windowFamily(window) === family
      }

      function groupWindowsByFamily(windows) {
        const map = new Map()
        for (const w of windows) {
          const fam = windowFamily(w)
          const list = map.get(fam) || []
          list.push(w)
          map.set(fam, list)
        }
        const groups = []
        for (const fam of [...CPA_FAMILIES, 'other']) {
          const list = map.get(fam)
          if (list && list.length > 0) {
            groups.push({ family: fam, windows: list })
          }
        }
        return groups
      }

      const quotaAccountName = (value) => typeof value === 'string' ? value.trim() : ''
      const quotaResetGroupKey = (provider, account) => JSON.stringify([provider, account])

      function localCalendarDate(date) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      }

      // ─── 大号精细带指针油表（展开面板用，#todo-77）─────────────────
      function QuotaBigFuelGauge(props) {
        const { balanceInfo, gaugeState, onCalibrate, translate } = props
        const [hoverCalibrate, setHoverCalibrate] = useState(false)
        const angle = gaugeState.needleAngle
        const symbol = balanceInfo.symbol
        const baselineText = `${symbol}${gaugeState.baseline.toFixed(2)}`
        const balanceText = balanceInfo.rawText

        return React.createElement('div', {
          'data-testid': 'quota-big-fuel-gauge',
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            marginTop: '8px',
            marginBottom: '8px',
            padding: '10px 4px 8px',
            borderRadius: '10px',
            background: 'var(--dsw-alias-surface-l1, rgba(127, 127, 127, 0.05))',
            border: '1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.1))',
          },
        },
          React.createElement('svg', {
            viewBox: '0 0 180 96',
            width: '180',
            height: '96',
            style: { overflow: 'visible', display: 'block' },
            'aria-hidden': true,
          },
            // 底轨（全段背景）
            React.createElement('path', {
              d: 'M 25 82 A 65 65 0 0 1 155 82',
              fill: 'none',
              stroke: 'var(--dsw-alias-border-l2)',
              strokeWidth: '7',
              strokeLinecap: 'round',
            }),
            // 红色区段 (0% ~ 20%): 180° 到 144°
            React.createElement('path', {
              d: 'M 25 82 A 65 65 0 0 1 37.4 43.8',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-error-primary)',
              strokeWidth: '7',
              strokeLinecap: 'round',
            }),
            // 黄色区段 (20% ~ 50%): 144° 到 90°
            React.createElement('path', {
              d: 'M 37.4 43.8 A 65 65 0 0 1 90 17',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-warn-primary)',
              strokeWidth: '7',
            }),
            // 绿色区段 (50% ~ 100%): 90° 到 0°
            React.createElement('path', {
              d: 'M 90 17 A 65 65 0 0 1 155 82',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-success-primary)',
              strokeWidth: '7',
              strokeLinecap: 'round',
            }),
            // E 标
            React.createElement('text', {
              x: '18',
              y: '86',
              fontSize: '11',
              fontWeight: '700',
              fill: 'var(--dsw-alias-state-error-primary)',
              textAnchor: 'end',
            }, 'E'),
            // F 标
            React.createElement('text', {
              x: '162',
              y: '86',
              fontSize: '11',
              fontWeight: '700',
              fill: 'var(--dsw-alias-state-success-primary)',
              textAnchor: 'start',
            }, 'F'),
            // 50% 顶部中点刻度线
            React.createElement('line', {
              x1: '90', y1: '17', x2: '90', y2: '23',
              stroke: 'var(--dsw-specific-menu)', strokeWidth: '1.5',
            }),
            // 轴心底座
            React.createElement('circle', {
              cx: '90',
              cy: '82',
              r: '7',
              fill: 'var(--dsw-alias-label-secondary)',
            }),
            // 指针组（以 90px 82px 为中心平滑旋转）
            React.createElement('g', {
              style: {
                transformOrigin: '90px 82px',
                transform: `rotate(${angle}deg)`,
                transition: 'transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1)',
              },
            },
              React.createElement('line', {
                x1: '90',
                y1: '82',
                x2: '90',
                y2: '26',
                stroke: 'var(--dsw-alias-label-primary)',
                strokeWidth: '2.4',
                strokeLinecap: 'round',
              }),
              React.createElement('circle', {
                cx: '90',
                cy: '27',
                r: '1.8',
                fill: gaugeState.color,
              })
            ),
            // 轴心中心圆点
            React.createElement('circle', {
              cx: '90',
              cy: '82',
              r: '3.5',
              fill: 'var(--dsw-specific-menu)',
            })
          ),
          // 数值与满额基准
          React.createElement('div', {
            style: {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              marginTop: '-6px',
              gap: '2px',
            },
          },
            React.createElement('div', {
              'data-testid': 'quota-gauge-balance-text',
              style: {
                fontSize: '20px',
                fontWeight: 700,
                color: 'var(--dsw-alias-label-primary)',
                lineHeight: '26px',
              },
            }, balanceText),
            React.createElement('div', {
              style: {
                fontSize: '11px',
                color: gaugeState.color,
                fontWeight: 600,
              },
            }, translate('quota.gauge.ratio', { percent: gaugeState.ratio })),
            React.createElement('div', {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                marginTop: '4px',
                fontSize: '11px',
                color: 'var(--dsw-alias-label-tertiary)',
              },
            },
              React.createElement('span', null, `${translate('quota.gauge.baseline')}: ${baselineText}`),
              React.createElement('button', {
                type: 'button',
                'data-testid': 'quota-gauge-calibrate-btn',
                title: translate('quota.gauge.calibrateTip', { amount: balanceText }),
                onClick: onCalibrate,
                onMouseEnter: () => setHoverCalibrate(true),
                onMouseLeave: () => setHoverCalibrate(false),
                style: {
                  background: 'none',
                  border: 'none',
                  padding: '1px 4px',
                  fontSize: '11px',
                  color: 'var(--dsw-alias-brand-primary)',
                  cursor: 'pointer',
                  textDecoration: hoverCalibrate ? 'underline' : 'none',
                },
              }, `[${translate('quota.gauge.calibrate')}]`)
            )
          )
        )
      }

      function renderAgentQuota(provider, models, translate) {
        const row = quotaStore.getSnapshot().providers?.find((item) => item.provider === provider)
        if (!row?.adapted || row.enabled === false) return translate('subagent.dock.unsupported')
        const windows = row.windows ?? []
        const families = row.kind === 'cliproxy' ? models.map(inferModelFamily).filter(Boolean) : []
        const realms = models.map(inferModelRealm).filter(Boolean)
        const matched = windows.filter((item) => families.length ? families.some((family) => windowMatchesFamily(item, family))
          : item.kindKey === 'realm-daily-tokens' && realms.includes(String(item.label).trim().toLowerCase()))
        const visible = families.length || matched.length ? matched : windows
        return React.createElement('div', null,
          row.refreshing ? translate('quota.refreshing') : row.errorCode ? translate(visible.length ? 'subagent.dock.stale' : 'subagent.dock.quotaFailed') : !visible.length ? translate('subagent.dock.noQuota') : null,
          ...visible.map((item) => renderQuotaWindowRow(item, translate, null, true)))
      }

      function QuotaRing(props) {
        const translate = useTranslation()
        const [quota, setQuota] = useState(quotaStore.getSnapshot())
        useEffect(() => quotaStore.subscribe(() => setQuota(quotaStore.getSnapshot())), [])
        // 重置卡分区的展开态（v1.9.1）：默认收起，只显示每个账号最近要到期的那张。
        // 键为 `panel:<组序>`，与额度页管理列表的展开态互不影响。
        const [expandedResetGroups, setExpandedResetGroups] = useState(new Set())
        const toggleResetGroup = (key) => setExpandedResetGroups((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
        // CPA 重置卡分区整体默认折叠：卡是手录的次要信息，弹窗里只留一行标题，
        // 点开标题才显示账号分组内容（非 CPA 行无标题，不折叠）。
        const [panelResetOpen, setPanelResetOpen] = useState(false)
        // 自愈（v1.1.2）：真实渲染器把 inject 产物按 (entry,binding) 缓存——刷新/首进
        // 旧会话时 directoryFor 可能因会话作用域尚未热身抛错，空 props 被缓存后圆环静默。
        // 注入失败也携带 sessionId；store 缺席时组件内按 serviceTimer 退避重试解析目录，
        // 成功即接管后续 effect（成功路径零变化，失败路径最多 7 次 ≈30s 后放弃）。
        const propsStore = props && props.directoryStore
        const sessionId = props && typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : undefined
        const [retriedStore, setRetriedStore] = useState(null)
        const store = propsStore !== undefined && propsStore !== null ? propsStore : retriedStore
        useEffect(() => {
          if (propsStore !== undefined && propsStore !== null) return undefined
          if (sessionId === undefined) return undefined
          let stopped = false
          let dispose = null
          const RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15000]
          const attempt = (round) => {
            if (stopped) return
            let models = null
            try {
              models = getModelDirectories()
            } catch (_) {
              models = null
            }
            // 服务彻底缺席（老版本 DSH）是永久条件：不重试、不挂定时器。
            if (models === undefined || models === null || typeof models.directoryFor !== 'function') return
            let next = null
            try {
              next = models.directoryFor(sessionId)
            } catch (_) {
              next = null
            }
            if (next !== null && next !== undefined && next.store !== undefined && next.store !== null) {
              setRetriedStore(next.store)
              try {
                const pending = next.load()
                if (pending && typeof pending.catch === 'function') pending.catch(() => {})
              } catch (_) {}
              return
            }
            if (round >= RETRY_DELAYS_MS.length) return
            dispose = serviceTimer.timeout(() => { dispose = null; attempt(round + 1) }, RETRY_DELAYS_MS[round])
          }
          attempt(0)
          return () => { stopped = true; if (dispose !== null) dispose() }
        }, [propsStore, sessionId])
        useEffect(() => {
          // 无 modelDirectories 服务（或条目 props 为空）：不启动轮询、不发 RPC、不渲染内容。
          if (!store) return undefined
          acquireQuotaLoop()
          return releaseQuotaLoop
        }, [store])
        const [directoryState, setDirectoryState] = useState(store ? store.getSnapshot() : null)
        useEffect(() => {
          if (!store) return undefined
          setDirectoryState(store.getSnapshot())
          return store.subscribe(() => setDirectoryState(store.getSnapshot()))
        }, [store])
        useEffect(() => {
          if (store && (directoryState === null || directoryState?.current == null) && props && typeof props.loadDirectory === 'function') props.loadDirectory()
        }, [store, directoryState, props && props.loadDirectory])
        const [open, setOpen] = useState(false)
        const rootRef = useRef(null)
        const panelRef = useRef(null)
        // 移动视口：弹层 portal 到 body，在对话区域下半部保持水平居中；宽视口保持圆环上方锚定。
        // matchMedia change 订阅让旋转/拖宽窗口时弹层几何实时迁移，open 态不丢。
        const [narrow, setNarrow] = useState(quotaNarrowViewport)
        useEffect(() => {
          if (typeof window === 'undefined' || window === null || typeof window.matchMedia !== 'function') return undefined
          const query = window.matchMedia('(max-width: 1023px)')
          const sync = () => setNarrow(query.matches)
          sync()
          if (typeof query.addEventListener === 'function') query.addEventListener('change', sync)
          else if (typeof query.addListener === 'function') query.addListener(sync)
          return () => {
            if (typeof query.removeEventListener === 'function') query.removeEventListener('change', sync)
            else if (typeof query.removeListener === 'function') query.removeListener(sync)
          }
        }, [])
        const [showAll, setShowAll] = useState(false)
        const provider = directoryState?.current?.provider ?? null
        const currentModel = directoryState?.current?.model ?? null
        const row = provider !== null ? (quota.providers || []).find((entry) => entry.provider === provider && entry.adapted === true && entry.enabled !== false) : null
        const allWindows = Array.isArray(row?.windows) ? row.windows : []

        // 当提供方是 cliproxy (CPA) 时，根据当前会话模型推断上游（Claude / Gemini / Codex）
        const family = row?.kind === 'cliproxy' ? inferModelFamily(currentModel) : null
        const familyLabel = family === 'claude' ? 'Claude' : family === 'gemini' ? 'Gemini' : family === 'codex' ? 'Codex' : null
        const matchedWindows = family !== null ? allWindows.filter((w) => windowMatchesFamily(w, family)) : allWindows
        const activeWindows = (matchedWindows.length > 0 && !showAll) ? matchedWindows : allWindows

        // 区域油表（Workbuddy 一类跨区域渠道）：当前模型的 `<realm>:` 前缀命中某个区域行时，
        // 圆环只读该区域（否则另一区 100% 会把正在用的区域盖掉）；命中不到就维持原「最紧窗口」口径。
        const modelRealm = inferModelRealm(currentModel)
        const realmWindows = modelRealm === null
          ? []
          : allWindows.filter((window) => window.kindKey === 'realm-daily-tokens' && String(window.label ?? '').trim().toLowerCase() === modelRealm)
        const displayWindows = realmWindows.length === 0
          ? activeWindows
          : [...realmWindows, ...activeWindows.filter((window) => realmWindows.indexOf(window) === -1)]

        const percentWindows = (realmWindows.length > 0 ? realmWindows : (matchedWindows.length > 0 ? matchedWindows : allWindows)).filter((window) => typeof window.percent === 'number')
        // 最紧约束：已用口径取最高占用；剩余口径取最低余量。两种口径并存时按压力值（贴近耗尽程度）比较。
        const pressureOf = (window) => (window.remaining === true ? 100 - window.percent : window.percent)
        const tightest = percentWindows.length > 0 ? percentWindows.reduce((best, current) => (pressureOf(current) > pressureOf(best) ? current : best), percentWindows[0]) : null

        // 余额型渠道判定（v1.9.1+ #todo-77）：无百分比窗口，但包含数字金额文本窗口
        const balanceInfo = tightest === null ? quotaExtractBalance(activeWindows) : null
        const isBalanceMode = balanceInfo !== null
        // 校准只落持久基准并触发重渲染；后续渲染一律走 resolveBalanceBaseline——
        // 规格参数 2 的充值检测无条件生效，不能被内存值短路冻结（校准后充值仍会抬基准）。
        const [, bumpCalibration] = useState(0)
        const currentBaseline = isBalanceMode
          ? resolveBalanceBaseline(provider, balanceInfo.amount, balanceInfo.currency)
          : 0
        const gaugeState = isBalanceMode
          ? computeBalanceGaugeState(balanceInfo.amount, currentBaseline, balanceInfo.currency)
          : null
        const handleCalibrate = () => {
          if (!isBalanceMode || !provider || !balanceInfo) return
          if (setManualBalanceBaseline(provider, balanceInfo.amount, balanceInfo.currency) !== null) bumpCalibration((tick) => tick + 1)
        }

        useEffect(() => {
          setShowAll(false)
        }, [provider, currentModel, open])

        // 切换会话/模型后，若目标 provider 有适配行但尚无数据（重启后首拉缺失等），
        // 主动补一次快照请求（宿主节流兜底）；Set 防抖避免发布→重渲染死循环。
        const quotaRefetchRequested = useRef(new Set())
        useEffect(() => {
          if (provider === null) return
          const matchedRow = (quota.providers || []).find((entry) => entry.provider === provider && entry.adapted === true)
          const needsData = matchedRow === undefined || (matchedRow.enabled !== false && Array.isArray(matchedRow.windows) === false && matchedRow.refreshing !== true && matchedRow.errorCode === undefined)
          if (needsData && !quotaRefetchRequested.current.has(provider)) {
            quotaRefetchRequested.current.add(provider)
            fetchQuotaSnapshot({ providers: [provider] })
          }
        }, [provider, quota])
        useEffect(() => {
          if (!open || typeof document === 'undefined') return undefined
          const onPointerDown = (event) => {
            if (rootRef.current && event.target instanceof Node && rootRef.current.contains(event.target)) return
            // portal 模式下面板挂在 body 下、不在 rootRef 子树内：点面板本体不算外点。
            if (panelRef.current && event.target instanceof Node && panelRef.current.contains(event.target)) return
            setOpen(false)
          }
          const onKeyDown = (event) => {
            if (event.key === 'Escape') setOpen(false)
          }
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [open])
        // 面板挂载几何：移动视口 portal 到 document.body 后 fixed，以底部为基准向上展开
        // （水平居中、下边缘锁定在触发区上方）；宽视口或 react-dom 缺席时锚定圆环上方。
        // 这两个 hook 必须在下面的 row 空判提前返回之前声明：组件「目录未就绪（返回 null）
        // → 数据落地同挂载重渲染」时 hook 数必须恒定，否则真实 React 抛
        // “Rendered more hooks than during the previous render”，圆环被槽位错误边界吞掉，
        // 表现为「切换模型（重挂载）后圆环才出现」。
        const centered = open && narrow && quotaCreatePortal !== null
          && typeof document !== 'undefined' && document.body !== null && document.body !== undefined
        const [bottomOffset, setBottomOffset] = useState(null)
        useEffect(() => {
          if (!open || !centered) return undefined
          const updatePos = () => {
            if (rootRef.current && typeof rootRef.current.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
              try {
                const rect = rootRef.current.getBoundingClientRect()
                if (rect && typeof rect.top === 'number' && Number.isFinite(rect.top)) {
                  setBottomOffset(Math.max(16, Math.round(window.innerHeight - rect.top + 8)))
                }
              } catch (_) {}
            }
          }
          updatePos()
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', updatePos)
            window.addEventListener('scroll', updatePos, true)
          }
          return () => {
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
              window.removeEventListener('resize', updatePos)
              window.removeEventListener('scroll', updatePos, true)
            }
          }
        }, [open, centered])
        if (row === undefined || row === null) return null
        // 纯用量统计（Workbuddy 网关）：既无百分比窗口也无余额金额，圆环没有可表达的量纲——
        // 不画空环、不显示假「剩余」。数据仍在设置页额度卡里完整展示。
        // 必须放在全部 hook 声明之后：提前 return 会让两次渲染的 hook 数不等，真实 React 直接抛错。
        if (allWindows.length > 0 && tightest === null && balanceInfo === null) return null
        const percent = tightest === null ? 0 : tightest.percent
        // 纯文本窗口（余额类：DeepSeek/Kimi/硅基流动）没有百分比可「已用」，头部按剩余口径显示；
        // 百分比窗口仍按方言的 remaining 标记切换已用/剩余。
        const hasPercentWindow = tightest !== null
        const remainingBasis = !hasPercentWindow || tightest.remaining === true
        const usedWord = remainingBasis ? translate('quota.panel.remaining') : translate('quota.panel.used')
        const color = isBalanceMode
          ? gaugeState.color
          : ((remainingBasis ? percent <= 20 : percent >= 80) ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)')
        const radius = 5.5
        const circumference = 2 * Math.PI * radius
        const providerDisplayName = row?.displayName || provider
        // 区域命中时把区域码也带上（「Workbuddy · cn」）：圆环没有文字，弹层头部要能说明读的是哪一区。
        const providerTag = [providerDisplayName, familyLabel, realmWindows.length > 0 ? modelRealm : null]
          .filter((part) => typeof part === 'string' && part !== '')
          .join(' · ')
        const ariaText = hasPercentWindow
          ? `${translate('quota.ring.label')} · ${providerTag} · ${usedWord} ${percent}%`
          : `${translate('quota.ring.label')} · ${providerTag}`
        const errorNode = row.errorCode !== undefined
          ? React.createElement('div', { style: { marginTop: '8px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary)' } },
              quotaErrorLine(row, translate))
          : null
        const updatedNode = row.refreshing === true || typeof row.fetchedAt === 'number'
          ? React.createElement('div', { style: { marginTop: '8px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
              row.refreshing === true ? translate('quota.refreshing') : translate('quota.updated', { time: formatClockTime(row.fetchedAt) }))
          : null
        // 面板先构造、再决定挂载方式（centered/bottomOffset 的 hook 声明在 row 空判之前）：
        // 移动视口 portal 到 document.body 后 fixed；宽视口或 react-dom 缺席时锚定圆环上方。
        const panelPeakSchedule = quotaPeakScheduleFor(row, allWindows)
        const triggerNode = React.createElement('button', {
            type: 'button',
            'data-testid': 'quota-ring-trigger',
            'aria-label': ariaText,
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            title: ariaText,
            onClick: () => {
              // 只在打开时补拉快照；关闭面板的那次请求没有意义（宿主闸门本就会兜住）。
              const next = !open
              if (next && rootRef.current && typeof rootRef.current.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
                try {
                  const rect = rootRef.current.getBoundingClientRect()
                  if (rect && typeof rect.top === 'number' && Number.isFinite(rect.top)) {
                    setBottomOffset(Math.max(16, Math.round(window.innerHeight - rect.top + 8)))
                  }
                } catch (_) {}
              }
              setOpen(next)
              if (next) fetchQuotaSnapshot({ providers: provider === null ? [] : [provider] })
            },
            style: { width: '28px', height: '28px', border: 'none', ...fullRound('999px'), background: 'transparent', cursor: 'pointer', display: 'grid', placeItems: 'center', padding: 0, color: 'var(--dsw-alias-label-secondary)' },
          },
          isBalanceMode
            ? React.createElement('svg', { viewBox: '0 0 20 20', width: '17', height: '17', 'aria-hidden': true, style: { display: 'block' } },
                React.createElement('path', {
                  d: 'M 3.8 15 A 7.5 7.5 0 1 1 16.2 15',
                  fill: 'none',
                  stroke: 'var(--dsw-alias-border-l3)',
                  strokeWidth: '2.2',
                  strokeLinecap: 'round',
                }),
                React.createElement('path', {
                  d: gaugeState.gear === 'high'
                    ? 'M 3.8 15 A 7.5 7.5 0 1 1 16.2 15'
                    : gaugeState.gear === 'mid'
                    ? 'M 3.8 15 A 7.5 7.5 0 0 1 10 3.0'
                    : 'M 3.8 15 A 7.5 7.5 0 0 1 2.6 9.2',
                  fill: 'none',
                  stroke: gaugeState.color,
                  strokeWidth: '2.2',
                  strokeLinecap: 'round',
                }),
                React.createElement('circle', {
                  cx: '10',
                  cy: '10.5',
                  r: '2.0',
                  fill: gaugeState.color,
                }),
                React.createElement('line', {
                  x1: '10',
                  y1: '10.5',
                  x2: gaugeState.gear === 'high' ? '13.9' : gaugeState.gear === 'mid' ? '10' : '6.1',
                  y2: gaugeState.gear === 'high' ? '8.25' : gaugeState.gear === 'mid' ? '5.5' : '12.8',
                  stroke: gaugeState.color,
                  strokeWidth: '2.0',
                  strokeLinecap: 'round',
                }))
            : React.createElement('svg', { viewBox: '0 0 14 14', width: '14', height: '14', 'aria-hidden': true },
                React.createElement('circle', { cx: '7', cy: '7', r: radius, fill: 'none', stroke: 'var(--dsw-alias-border-l3)', strokeWidth: '2' }),
                React.createElement('circle', {
                  cx: '7', cy: '7', r: radius, fill: 'none', stroke: color, strokeWidth: '2', strokeLinecap: 'round',
                  strokeDasharray: `${(circumference * percent) / 100} ${circumference}`,
                  transform: 'rotate(-90 7 7)',
                })))
        const panelNode = open ? React.createElement('div', {
          ref: panelRef,
          role: 'dialog',
          'aria-label': translate('quota.panel.title'),
          'data-testid': 'quota-ring-panel',
          style: centered
            ? { position: 'fixed', left: '50%', bottom: (bottomOffset !== null ? bottomOffset : 80) + 'px', transform: 'translateX(-50%)', zIndex: 1000, boxSizing: 'border-box', width: 'min(280px, calc(100vw - 32px))', maxHeight: `min(560px, calc(100dvh - ${(bottomOffset !== null ? bottomOffset : 80) + 16}px))`, overflowY: 'auto', padding: '12px', borderRadius: '12px', background: 'var(--dsw-specific-menu)', border: '1px solid var(--dsw-alias-border-inverted)', boxShadow: 'var(--dsw-shadow-lv3)' }
            : { position: 'absolute', bottom: 'calc(100% + 8px)', right: 0, zIndex: 100, boxSizing: 'border-box', width: 'max-content', minWidth: '240px', maxWidth: 'min(480px, calc(100vw - 32px))', padding: '12px', borderRadius: '12px', background: 'var(--dsw-specific-menu)', border: '1px solid var(--dsw-alias-border-inverted)', boxShadow: 'var(--dsw-shadow-lv3)' },
        },
          React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px' } },
            React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, usedWord),
            React.createElement('span', { style: { marginLeft: 'auto', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, providerTag)),
          ...(isBalanceMode
            ? [React.createElement(QuotaBigFuelGauge, {
                key: 'panel-big-fuel-gauge',
                balanceInfo,
                gaugeState,
                onCalibrate: handleCalibrate,
                translate,
              })]
            : []),
          React.createElement('div', { style: { marginTop: isBalanceMode ? '4px' : '10px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            (() => {
              const ringGroups = (row?.kind === 'cliproxy' && (showAll || family === null)) ? groupWindowsByFamily(activeWindows) : null
              if (ringGroups && ringGroups.length > 1) {
                return ringGroups.map((group, groupIndex) => React.createElement('div', {
                  key: `ring-family-${group.family}`,
                  'data-testid': `quota-ring-family-${group.family}`,
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    marginTop: groupIndex === 0 ? '0' : '4px',
                    paddingTop: groupIndex === 0 ? '0' : '8px',
                    borderTop: groupIndex === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1)',
                  },
                },
                  React.createElement('div', {
                    'data-testid': `quota-ring-family-title-${group.family}`,
                    style: {
                      fontSize: '11px',
                      fontWeight: 600,
                      color: 'var(--dsw-alias-label-secondary)',
                    },
                  }, translate('quota.family.' + group.family)),
                  group.windows.map((window) => renderQuotaWindowRow(window, translate, null))
                ))
              }
              return displayWindows.map((window) => renderQuotaWindowRow(window, translate, null))
            })()),
          allWindows.length > matchedWindows.length && matchedWindows.length > 0
            ? React.createElement('div', { style: { marginTop: '6px', textAlign: 'center' } },
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'quota-ring-toggle-all',
                  onClick: () => setShowAll(!showAll),
                  style: {
                    fontSize: '11px',
                    color: 'var(--dsw-alias-brand-primary)',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    padding: '2px 6px',
                    textDecoration: 'underline',
                  },
                }, showAll ? translate('quota.filter.currentOnly') : translate('quota.filter.showAll', { count: allWindows.length })))
            : null,
          ...(panelPeakSchedule !== null
            ? [React.createElement(QuotaPeakTimeline, { key: 'panel-peak-timeline', showCaption: false, schedule: panelPeakSchedule })]
            : []),
          ...(() => {
            // 重置卡分区（弹窗）：按账号独立展示，**每账号默认只展开最近要到期的那张**，
            // 其余折叠在「另有 N 张」后面（多账号下既分得清归属，也不会一屏铺满旧卡）。
            const groups = groupResetCards(row.resetCards)
            if (groups.length === 0) return []
            // 折叠态也要让用户看到最近一张卡的时间（用户点名）：全局取「最近要到期」的那张，
    // 带账号前缀标明归属；展开后由分组渲染接管，此行不再出现。
            const collapsedNearest = row?.kind === 'cliproxy' && !panelResetOpen
              ? (() => {
                  const card = orderResetCardsByNearest(row.resetCards)[0]
                  if (card === undefined) return null
                  const owner = groups.find((group) => group.cards.includes(card))?.account ?? ''
                  return { owner, content: resetCardContent(card, translate) }
                })()
              : null
            return [React.createElement('div', {
              key: 'panel-reset-cards',
              'data-testid': 'panel-reset-cards',
              style: { marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)', display: 'flex', flexDirection: 'column', gap: '6px' },
            },
            // CPA 的卡都归属 codex 账号：弹窗窗口区已按 Codex/Gemini 分族展示，分区若不标
            // codex，只看 Gemini 窗口时极易把这张卡读成 Gemini 的重置卡。标题即折叠钮
            // （默认收起，点开才是账号分组内容，与「配置」钮同款 ▸/▾ 前缀）；非 CPA 行
            // 无标题、不折叠，行为不变。
            row?.kind === 'cliproxy'
              ? React.createElement('button', {
                  key: 'panel-reset-title',
                  type: 'button',
                  'data-testid': 'quota-panel-reset-title',
                  'aria-expanded': String(panelResetOpen),
                  onClick: () => setPanelResetOpen(!panelResetOpen),
                  style: { display: 'flex', alignItems: 'center', alignSelf: 'flex-start', fontSize: '11px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, textAlign: 'left' },
                }, controlGlyph('expand', panelResetOpen), `${translate('quota.resetCard.codexTitle')}`)
              : null,
            collapsedNearest !== null ? React.createElement('div', {
              'data-testid': 'quota-panel-reset-nearest',
              style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', lineHeight: '16px', color: collapsedNearest.content.textColor },
            },
            React.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: collapsedNearest.content.iconColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0 } },
              React.createElement('rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }),
              React.createElement('line', { x1: 2, y1: 10, x2: 22, y2: 10 })),
            React.createElement('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              `${collapsedNearest.owner !== '' ? `${collapsedNearest.owner} · ` : ''}${collapsedNearest.content.expiry !== '' ? `${collapsedNearest.content.title} · ${collapsedNearest.content.expiry}` : collapsedNearest.content.title}`)) : null,
            ...(row?.kind === 'cliproxy' && !panelResetOpen ? [] : groups.map((group, groupIndex) => {
              const expanded = expandedResetGroups.has(`panel:${groupIndex}`)
              const shown = expanded ? group.cards : group.cards.slice(0, 1)
              const hidden = group.cards.length - shown.length
              // 账号名兜底：provider 级组用「重置卡」标题词条，账号组直接用账号标识（纯数据）。
              const owner = group.account !== '' ? group.account : translate('quota.resetCard.title')
              return React.createElement('div', {
                key: `panel-reset-group-${groupIndex}`,
                'data-testid': `quota-panel-reset-group-${groupIndex}`,
                style: { display: 'flex', flexDirection: 'column', gap: '2px' },
              },
              // 账号名行：多组时各组都要归属；只有一组但它是账号组时同样要标——CPA 禁用
              // 账号后块里只剩一张无窗口的卡，不标名就分不出是哪个 codex 号的。
              // provider 级单组不标（卡行标题本就是「重置卡」，没有归属可言）。
              groups.length > 1 || group.account !== ''
                ? React.createElement('div', { 'data-testid': `quota-panel-reset-owner-${groupIndex}`, title: owner, style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, owner)
                : null,
              shown.map((card, cardIndex) => {
                const content = resetCardContent(card, translate)
                return React.createElement('div', {
                  key: `panel-reset-card-${cardIndex}`,
                  'data-testid': `quota-panel-reset-card-${groupIndex}-${cardIndex}`,
                  style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', lineHeight: '16px', color: content.textColor },
                },
                React.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: content.iconColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0 } },
                  React.createElement('rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }),
                  React.createElement('line', { x1: 2, y1: 10, x2: 22, y2: 10 })),
                React.createElement('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, content.expiry !== '' ? `${content.title} · ${content.expiry}` : content.title))
              }),
              hidden > 0
                ? React.createElement('button', {
                    type: 'button',
                    'data-testid': `quota-panel-reset-more-${groupIndex}`,
                    onClick: () => toggleResetGroup(`panel:${groupIndex}`),
                    style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-brand-primary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                  }, translate('quota.resetCard.more', { count: hidden }))
                : null,
              expanded && group.cards.length > 1
                ? React.createElement('button', {
                    type: 'button',
                    'data-testid': `quota-panel-reset-less-${groupIndex}`,
                    onClick: () => toggleResetGroup(`panel:${groupIndex}`),
                    style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                  }, translate('quota.resetCard.less'))
                : null)
            })))]
          })(),
          errorNode,
          updatedNode) : null
        return React.createElement('span', { ref: rootRef, style: { position: 'relative', display: 'inline-flex' } },
          triggerNode,
          centered ? quotaCreatePortal(panelNode, document.body) : panelNode)
      }

      // 两个入口先读同一份快照；概览按本地布局决定是否请求。
      function useQuotaPageRefresh(page) {
        useEffect(() => {
          if (!page) return
          ensureQuotaCardsSynced()
          let acquired = false
          const acquire = () => {
            if (acquired) return
            acquired = true
            acquireQuotaLoop({ all: true })
          }
          const cancel = page === 'overview' ? deferOverview(1000, acquire) : null
          if (!cancel) acquire()
          return () => {
            cancel?.()
            if (acquired) releaseQuotaLoop({ all: true })
          }
        }, [page])
      }
      function useQuotaPageSnapshot() {
        const [quota, setQuota] = useState(() => quotaStore.getSnapshot())
        useEffect(() => {
          const update = () => setQuota(quotaStore.getSnapshot())
          const unsubscribe = quotaStore.subscribe(update)
          update()
          return unsubscribe
        }, [])
        return quota
      }

      const canRefreshQuotaRow = row => row.enabled !== false && !row.refreshing && row.grant?.state !== 'required'

      async function refreshQuotaRows(rows, request, translate) {
        const results = await Promise.all(rows.map(request))
        const failed = rows.filter((_, i) => !results[i])
        if (results.some(Boolean) && !await fetchQuotaSnapshot({ scope: 'all' })) return { ok: false, message: translate('quota.refresh.failed') }
        return failed.length ? { ok: false, message: translate('quota.refreshAllFailed', { names: failed.map(row => row.displayName || row.provider).join(', ') }) } : { ok: true }
      }

      function OverviewQuotaSnapshot({ translate, icons, navigation }) {
        const quota = useQuotaPageSnapshot()
        const feedback = useRefreshFeedback()
        const [, redraw] = useState(0)
        useEffect(() => subscribeQuotaCards(() => redraw(tick => tick + 1)), [])
        const hidden = new Set(readQuotaCardHidden())
        const adapted = (quota.providers || []).filter(row => row.adapted === true)
        const rows = applyQuotaCardOrder(adapted, readQuotaCardOrder()).filter(row => !hidden.has(row.provider))
        const refreshId = 'overview-refresh-quota'
        const busy = rows.some(row => row.enabled !== false && row.refreshing)
        const refreshable = rows.filter(canRefreshQuotaRow)
        const refresh = () => feedback.run(refreshId, async () => {
          if (!adapted.length) return fetchQuotaSnapshot({ scope: 'all' })
          return refreshQuotaRows(refreshable, async row => {
            try { return (await rpcCall('quota-refresh', { provider: row.provider }))?.ok === true } catch (_) { return false }
          }, translate)
        })
        const currencyOf = w => typeof w.text === 'string' && /^[A-Z]{3}$/.test(w.label) && /balance/.test(w.kindKey || w.id) ? w.label : ''
        const periodLabels = ['5h', translate('overview.quota.week'), translate('quota.window.monthly'), 'MCP']
        const periodRank = w => {
          const kind = w.kindKey || w.id
          if (/^(rolling|five-hour|5h|(codex|claude|gemini)-5h|tokens-limit-u3-n5)$/.test(kind)) return 0
          if (/^(weekly|week|(codex|claude|gemini)-week|tokens-limit-u6-n1)$/.test(kind)) return 1
          if (/^(monthly|month|codex-month|credit-pool)$/.test(kind)) return 2
          if (/^time-limit(?:-|$)/.test(kind)) return 3
          return periodLabels.length
        }
        const renderWindow = (provider, w) => {
          const label = periodLabels[periodRank(w)] ?? quotaWindowDisplayLabel({ ...w, label: '' }, translate)
          const text = w.text ?? quotaWindowPartsText(w, translate)
          const basis = translate(w.remaining ? 'quota.panel.remaining' : 'quota.panel.used')
          const currency = currencyOf(w)
          const prefix = text == null ? basis : currency && !text.includes(currency) ? currency : ''
          return React.createElement('div', { key: w.id, className: 'dshsvc-oq-window', 'data-text': text != null ? '' : undefined, 'data-pair': prefix ? '' : undefined },
            React.createElement('span', null, label, w.stale ? ` · ${translate('quota.window.stale')}` : null),
            text == null ? quotaBar(`overview-quota-bar-${provider}-${w.id}`, w.percent, '4px', w.remaining === true) : null,
            React.createElement('b', { title: text == null ? `${basis} ${quotaWindowValueText(w)}` : undefined },
              prefix ? React.createElement('span', null, prefix) : null,
              text == null ? ` ${w.percent}%` : text))
        }
        const renderProvider = row => {
          const groups = new Map()
          const name = row.displayName || row.provider
          for (const w of Array.isArray(row.windows) ? row.windows : []) {
            if (!w || (!Number.isFinite(w.percent) && typeof w.text !== 'string' && quotaWindowPartsText(w, translate) === null)) continue
            const family = row.kind === 'cliproxy' ? windowFamily(w) : 'other'
            const account = currencyOf(w) ? '' : quotaAccountName(w.label)
            const key = JSON.stringify([row.provider, family, account])
            // CPA 账号只用于区分分组，不在概览中展示。
            if (!groups.has(key)) groups.set(key, { family, account: row.kind === 'cliproxy' ? '' : account, windows: [] })
            groups.get(key).windows.push(w)
          }
          if (!groups.size) groups.set(row.provider, { family: 'other', account: '', windows: [] })
          return Array.from(groups, ([key, { family, account, windows }]) => {
            const title = family === 'other' ? name : translate(`quota.family.${family}`)
            const icon = family === 'other' ? row.provider : family === 'codex' ? 'openai' : family
            const note = [title !== name && name, account, row.refreshing && translate('quota.refreshing'),
              row.errorCode && windows.length > 0 && translate('quota.window.stale')].filter(Boolean).join(' · ')
            const empty = row.enabled === false ? 'quota.card.paused' : row.grant?.state === 'required' ? 'quota.grant.required' : row.errorCode ? 'quota.refresh.failed' : 'quota.empty'
            return React.createElement('div', { key, className: 'dshsvc-overview-quota-row' },
              React.createElement('div', { className: 'dshsvc-oq-identity' },
                icons ? modelIconNode(icon, 18, {}, `overview-quota-icon-${row.provider}`) : null,
                React.createElement('div', null, React.createElement('strong', null, title), note ? React.createElement('small', null, note) : null)),
              row.enabled === false || !windows.length ? React.createElement('span', null, translate(empty))
                : React.createElement('div', { className: 'dshsvc-oq-windows' },
                    windows.sort((a, b) => periodRank(a) - periodRank(b)).map(w => renderWindow(row.provider, w))))
          })
        }
        const items = rows.flatMap(renderProvider)
        return React.createElement('div', { 'data-testid': 'overview-quota-snapshot', style: { '--oq-value-width': currentUiLocale() === 'zh' ? '88px' : '120px' } },
          React.createElement(SvcSectionHeader, { title: translate('overview.widget.quota'), style: { marginBottom: '6px' }, action:
            React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
              refreshButtonNode({ testId: refreshId, title: translate('quota.refreshAllHint'), translate, busy,
                disabled: navigation.disabled || (adapted.length > 0 && !refreshable.length && !busy),
                phase: feedback.phaseOf(refreshId), failureMessage: feedback.messageOf(refreshId), onClick: refresh }),
              overviewLinkButton('overview-open-quota', navigation, translate('overview.openQuota'))) }),
          !items.length
            ? React.createElement('p', { style: { fontSize: '13px', color: 'var(--dsh-svc-text-muted)', margin: '4px 0 0' } }, translate(adapted.length ? 'quota.order.allHidden' : 'overview.quota.empty'))
            : React.createElement('div', { className: 'dshsvc-oq-list', 'data-cols': items.length >= 2 ? '2' : '1' }, items))
      }

      function RemoteQuotaCard({ editing, onEditingChange, onCanEditChange } = {}) {
        const translate = useTranslation()
        const { value: features } = useFeatures()
        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const sectionTitle = { fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' }
        // 刷新反馈状态在卡片容器里按 provider 记账（每个按钮独立，共享同一份手动刷新语义）。
        const { run: runRefreshFeedback, phaseOf: refreshPhaseOf, messageOf: refreshMessageOf } = useRefreshFeedback()
        const quota = useQuotaPageSnapshot()
        // 重置卡分区的展开态（v1.9.1）：默认收起，每个账号只显示最近要到期的那张。
        // 按渠道和真实账号名定位，与圆环弹窗的展开态互不影响。
        const [expandedResetGroups, setExpandedResetGroups] = useState(new Set())
        const toggleResetGroup = (key) => setExpandedResetGroups((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
        // 排序、显隐与列宽的多端同步：进入额度页时拉一次后端权威值（拉取失败下次进入重试），
        // 并订阅本地/远端变更刷新管理列表。
        useEffect(() => {
          const update = () => {
            setCardOrder(readQuotaCardOrder())
            setCardHidden(readQuotaCardHidden())
            setCardSpans(readQuotaCardSpans())
          }
          return subscribeQuotaCards(update)
        }, [])
        const [configError, setConfigError] = useState('')
        const providers = quota.providers || []
        const [cardEditor, setCardEditor] = useState(null)
        // v0.39 卡片分区（确认规格：身份 → 核心余额 → 最紧窗口 → 重置 → 折叠配置）。
        // 配置区（凭据入口/类型切换等）按卡折叠，一次只开一张。
        const [advancedOpen, setAdvancedOpen] = useState(null)
        const [quotaActionsOpen, setQuotaActionsOpen] = useState(null)
        const quotaActionsRef = useRef(null)
        useEffect(() => {
          if (quotaActionsOpen === null || typeof document === 'undefined') return undefined
          const closeOutside = (event) => {
            if (!quotaActionsRef.current?.contains(event.target)) setQuotaActionsOpen(null)
          }
          document.addEventListener('pointerdown', closeOutside, true)
          return () => document.removeEventListener('pointerdown', closeOutside, true)
        }, [quotaActionsOpen])
        const [quotaDeleteTarget, setQuotaDeleteTarget] = useState(null)
        const [quotaCardPending, setQuotaCardPending] = useState(null)
        const [quotaCardError, setQuotaCardError] = useState(null)
        const [cardDraft, setCardDraft] = useState({ accountChoice: '', manualAccount: '', date: '', time: '', label: '' })
        const [resetCardError, setResetCardError] = useState('')
        const [resetCardSaving, setResetCardSaving] = useState(false)
        const resetCardInFlight = useRef(false)
        const openCardEditor = (row) => {
          const codex = row.kind === 'cliproxy'
          const accounts = codex ? [...new Set([
            ...(row.windows ?? []).filter((window) => windowFamily(window) === 'codex').map((window) => quotaAccountName(window.label)),
            ...(row.resetCards ?? []).map((card) => quotaAccountName(card.account)),
          ].filter(Boolean))] : []
          setCardDraft({ accountChoice: '', manualAccount: '', date: localCalendarDate(new Date()), time: '', label: '' })
          setResetCardError('')
          setCardEditor({ provider: row.provider, name: row.displayName || row.provider, codex, accounts })
        }
        const closeCardEditor = () => { if (!resetCardInFlight.current) setCardEditor(null) }
        const resetAccount = cardEditor?.codex
          ? cardEditor.accounts.length === 0 || cardDraft.accountChoice === 'manual'
            ? quotaAccountName(cardDraft.manualAccount)
            : cardEditor.accounts.find((account) => `account:${account}` === cardDraft.accountChoice) ?? ''
          : ''
        const resetAccountValid = !cardEditor?.codex || (resetAccount !== '' && resetAccount.length <= 128)
        // 凭据填写窗口（v0.24）：未配置行的「填写 API 密钥」内联表单；宿主写入凭据库后立即强制
        // 重拉该 provider（清退避闸），密钥值只随保存请求发出、绝不回显。
        const [credEditor, setCredEditor] = useState(null)
        const [credDraft, setCredDraft] = useState({ name: '', value: '', shared: false })
        const [credConfirm, setCredConfirm] = useState(null)
        const [credChangeBusy, setCredChangeBusy] = useState(false)
        const [credGrantBusy, setCredGrantBusy] = useState(false)
        const [credGrantError, setCredGrantError] = useState(null)
        const [credGrantRevokeArmed, setCredGrantRevokeArmed] = useState(false)
        const [quotaPreview, setQuotaPreview] = useState(null)
        useEffect(() => {
          if (!credGrantRevokeArmed) return undefined
          const handle = setTimeout(() => setCredGrantRevokeArmed(false), 3000)
          return () => clearTimeout(handle)
        }, [credGrantRevokeArmed])
        // 清除已存凭据的两段式确认武装态（skill 开关同款）：3 秒无第二击自动复位。
        const [credClearArmed, setCredClearArmed] = useState(false)
        useEffect(() => {
          if (!credClearArmed) return undefined
          const handle = setTimeout(() => setCredClearArmed(false), 3000)
          return () => clearTimeout(handle)
        }, [credClearArmed])
        const closeCredEditor = () => {
          setCredEditor(null)
          setCredDraft({ name: '', value: '', shared: false })
          setCredClearArmed(false)
          setCredConfirm(null)
          setCredGrantError(null)
        }
        const openCredEditor = (row) => {
          const hints = Array.isArray(row.credentialHints) ? row.credentialHints : []
          const dedicated = row.grant?.independent === true && typeof row.grant?.ref === 'string' ? row.grant.ref : ''
          // 默认选中「已配置」的那个槽位（别名链里可能已有生效值）；全空才落回主名。
          setCredEditor({ provider: row.provider })
          setCredDraft({ name: dedicated || (hints.find((hint) => hint.configured === true) ?? hints[0])?.name || (typeof row.grant?.ref === 'string' ? row.grant.ref : ''), value: '', shared: false })
          setCredClearArmed(false)
          setCredConfirm(null)
          setCredGrantError(null)
        }
        const credentialFailCopy = (res) => {
          const code = String(res?.error ?? '')
          const known = ['unknown-hint', 'invalid-value', 'credentials-unavailable', 'grant-required', 'not-granted', 'confirm-required', 'plan-expired', 'plan-changed', 'grant-changed']
          const reason = known.includes(code) ? translate(`quota.credential.${code}`) : `${code}${res?.detail ? ` (${res.detail})` : ''}`
          return translate('quota.credential.saveFailed', { error: reason })
        }
        // 授权范围可能带仅用于稳定性校验的指纹，界面只呈现用户能识别的源站。
        const grantTargetText = (target) => {
          const origins = String(target ?? '').split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
            const match = /^(https?):\/\/([^/?#]+)/i.exec(part)
            if (match === null) return ''
            const authority = match[2].replace(/^.*@/, '').toLowerCase()
            return authority === '' ? '' : `${match[1].toLowerCase()}://${authority}`
          }).filter(Boolean)
          return [...new Set(origins)].join(', ') || '—'
        }
        const grantCredential = async (providerName, scope) => {
          if (credGrantBusy) return
          setCredGrantBusy(true)
          setCredGrantError(null)
          try {
            const res = await rpcCall('quota-grant', { provider: providerName, scope })
            if (res?.ok !== true) {
              setCredGrantError({ provider: providerName, message: credentialFailCopy(res) })
              return
            }
            setCredGrantRevokeArmed(false)
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setCredGrantError({ provider: providerName, message: translate('quota.saveFailed', { error: 'network' }) })
          } finally {
            setCredGrantBusy(false)
          }
        }
        const revokeCredentialGrant = async (providerName) => {
          if (credGrantBusy) return
          setCredGrantBusy(true)
          setCredGrantError(null)
          try {
            const res = await rpcCall('quota-grant-revoke', { provider: providerName })
            if (res?.ok !== true) {
              setCredGrantError({ provider: providerName, message: credentialFailCopy(res) })
              return
            }
            setCredGrantRevokeArmed(false)
            await fetchQuotaSnapshot({ providers: [] })
          } catch (_) {
            setCredGrantError({ provider: providerName, message: translate('quota.saveFailed', { error: 'network' }) })
          } finally {
            setCredGrantBusy(false)
          }
        }
        const finishCredentialChange = () => {
          closeCredEditor()
          setCredGrantError(null)
          setCredGrantRevokeArmed(false)
        }
        const saveCredential = async (providerName, confirmedPlan = null) => {
          if (credChangeBusy) return
          setCredChangeBusy(true)
          setConfigError('')
          try {
            const res = await rpcCall('quota-credential-set', confirmedPlan === null
              ? { provider: providerName, name: credDraft.name, value: credDraft.value, preview: true, ...(credDraft.shared === true ? { shared: true } : {}) }
              : { provider: providerName, name: credDraft.name, value: credDraft.value, planId: confirmedPlan.planId, confirm: true, ...(confirmedPlan.shared === true ? { shared: true } : {}) })
            if (res?.ok !== true) {
              setConfigError(credentialFailCopy(res))
              return
            }
            if (confirmedPlan === null && res?.value?.requiresConfirm === true) {
              if (typeof res.value.planId !== 'string' || res.value.planId === '') {
                setConfigError(credentialFailCopy({ error: 'plan-expired' }))
                return
              }
              setCredConfirm({ operation: 'set', provider: providerName, ref: typeof res.value.ref === 'string' ? res.value.ref : '', planId: res.value.planId, shared: credDraft.shared === true || res.value.shared === true, truncated: res.value.truncated, users: res.value.users ?? [], externalConsumersUnknown: res.value.externalConsumersUnknown === true })
              return
            }
            finishCredentialChange()
            // 凭据写入会撤销旧授权；只刷新凭据/授权状态，获授权之前不再探测上游。
            await fetchQuotaSnapshot({ providers: [] })
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          } finally { setCredChangeBusy(false) }
        }
        const clearCredential = async (providerName, name, confirmedPlan = null) => {
          if (credChangeBusy) return
          setCredChangeBusy(true)
          setConfigError('')
          try {
            const res = await rpcCall('quota-credential-unset', confirmedPlan === null
              ? { provider: providerName, name, preview: true }
              : { provider: providerName, name, planId: confirmedPlan.planId, confirm: true })
            if (res?.ok !== true) {
              setConfigError(credentialFailCopy(res))
              return
            }
            if (confirmedPlan === null && res?.value?.requiresConfirm === true) {
              if (typeof res.value.planId !== 'string' || res.value.planId === '' || typeof res.value.ref !== 'string' || res.value.ref === '') {
                setConfigError(credentialFailCopy({ error: 'plan-expired' }))
                return
              }
              setCredConfirm({ operation: 'unset', provider: providerName, ref: res.value.ref, planId: res.value.planId, shared: res.value.shared === true, truncated: res.value.truncated, users: res.value.users ?? [], externalConsumersUnknown: res.value.externalConsumersUnknown === true })
              return
            }
            finishCredentialChange()
            await fetchQuotaSnapshot({ providers: [] })
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          } finally { setCredChangeBusy(false) }
        }
        const saveResetCard = async () => {
          if (cardEditor === null || !resetAccountValid || resetCardInFlight.current) return
          const expiresAt = cardDraft.date === '' || cardDraft.time === '' ? cardDraft.date : `${cardDraft.date}T${cardDraft.time}`
          const expiry = resetCardExpiryMs(expiresAt)
          if (expiry !== null && expiry < Date.now()) {
            setResetCardError(translate('quota.resetCard.expiryInPast'))
            return
          }
          resetCardInFlight.current = true
          setResetCardSaving(true)
          setResetCardError('')
          try {
            const payload = { provider: cardEditor.provider }
            if (cardEditor.codex) payload.account = resetAccount
            if (expiresAt !== '') payload.expiresAt = expiresAt
            if (cardDraft.label.trim() !== '') payload.label = cardDraft.label.trim()
            const res = await rpcCall('quota-reset-card', payload)
            if (res?.ok !== true) {
              setResetCardError(res?.error === 'too-many-cards'
                ? translate('quota.resetCard.limit')
                : translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            if (cardEditor.codex) setExpandedResetGroups((current) => new Set([...current, quotaResetGroupKey(cardEditor.provider, resetAccount)]))
            setCardEditor(null)
            // 只重读快照以显示新记录；新增重置卡不需要查询上游，暂停状态也不变。
            void fetchQuotaSnapshot({ providers: [] })
          } catch (error) {
            const detail = error instanceof Error && typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : 'network'
            setResetCardError(translate('quota.saveFailed', { error: detail }))
          } finally {
            resetCardInFlight.current = false
            setResetCardSaving(false)
          }
        }
        // 逐条移除：provider + 宿主下发的卡片 id 定位，不再依赖「每 provider 一张」的旧约束。
        const removeResetCard = async (providerName, cardId) => {
          setConfigError('')
          try {
            await rpcCall('quota-reset-card', { provider: providerName, remove: true, id: cardId })
            await fetchQuotaSnapshot({ scope: 'all' })
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        // 手动重试/连接：确定性失败转手动模式后，这是唯一还能打上游的入口——宿主对它跳过手动模式
        // 与退避/TTL/间隔，只保留不可绕过的手动冷却（refresh-cooldown 带 nextAllowedAt）；单飞仍生效。
        // 落定接续（fetchQuotaSnapshot 的 settle 补拉）统一接管，这里不自建补拉定时器。
        const refreshProvider = async (providerName, batch = false) => {
          if (!batch) setConfigError('')
          try {
            const res = await rpcCall('quota-refresh', { provider: providerName })
            if (res?.ok !== true) {
              const code = String(res?.error ?? '')
              // 冷却不是失败，是「刚刚已连接」：给本地化文案 + 剩余等待时间，绝不显示原始码。
              if (code === 'refresh-cooldown' && typeof res?.nextAllowedAt === 'number') {
                const message = translate('quota.refresh.cooldown', { time: formatClockTime(res.nextAllowedAt) })
                if (!batch) setConfigError(message)
                return { ok: false, message }
              }
              const message = code === 'unknown-provider' ? translate('quota.unknownProvider') : code === 'not-adapted' ? translate('quota.unadapted') : code === 'quota-paused' ? translate('quota.card.paused') : translate('quota.saveFailed', { error: code })
              if (!batch) setConfigError(message)
              return { ok: false, message }
            }
            if (!batch) await fetchQuotaSnapshot({ scope: 'all' })
            return { ok: true }
          } catch (_) {
            const message = translate('quota.saveFailed', { error: 'network' })
            if (!batch) setConfigError(message)
            return { ok: false, message }
          }
        }
        const requestQuotaConfig = async (payload) => {
          setConfigError('')
          try {
            const res = await rpcCall('quota-config', payload)
            if (res?.ok !== true) {
              setConfigError(res?.error === 'unknown-provider' ? translate('quota.unknownProvider') : translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            await fetchQuotaSnapshot({ scope: 'all' })
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        const refreshAfterQuotaEdit = (provider) => providers.find((row) => row.provider === provider)?.enabled === false
          ? fetchQuotaSnapshot({ providers: [] })
          : refreshProvider(provider)
        // kind 传 null = 显式停用（宿主存 null，baseURL 可推断也不外呼）。
        const adaptProvider = (providerName, kind) => requestQuotaConfig({ provider: providerName, kind })
        // 删掉手动覆盖键，回退 baseURL 自动推断。
        const clearAdaptedKind = (providerName) => requestQuotaConfig({ provider: providerName, clear: true })
        const updateQuotaCard = async (provider, change) => {
          if (quotaCardPending !== null) return
          setQuotaCardPending(provider)
          setQuotaCardError(null)
          try {
            const res = await rpcCall('quota-config', { provider, ...change })
            if (res?.ok !== true) {
              setQuotaCardError({ provider, text: translate('quota.saveFailed', { error: String(res?.error ?? '') }) })
              return
            }
            if (change.kind === null) {
              setQuotaDeleteTarget(null)
              setAdvancedOpen((current) => current === provider ? null : current)
              if (credEditor?.provider === provider) closeCredEditor()
              if (cardEditor?.provider === provider) setCardEditor(null)
              if (realmCapDraft?.provider === provider) setRealmCapDraft(null)
            }
            await fetchQuotaSnapshot({ providers: change.enabled === true ? [provider] : [] })
          } catch (_) {
            setQuotaCardError({ provider, text: translate('quota.saveFailed', { error: 'network' }) })
          } finally { setQuotaCardPending(null) }
        }
        // 油表分母（每日模型量）在额度页配置：输入框按 M tokens 展示（用户口径「200M」），
        // 提交前乘 1e6 换成绝对值——宿主侧只认 tokens，不认单位字符串。
        const [realmCapDraft, setRealmCapDraft] = useState(null)
        const [realmCapSaving, setRealmCapSaving] = useState(false)
        const openRealmCapEditor = (row) => {
          const caps = row?.realmCaps !== null && typeof row?.realmCaps === 'object' ? row.realmCaps : {}
          const values = {}
          for (const [realm, value] of Object.entries(caps)) {
            const millions = Number(value) / 1e6
            values[realm] = Number.isFinite(millions) && millions > 0 ? String(Math.round(millions * 100) / 100) : ''
          }
          setRealmCapDraft({ provider: row.provider, values })
          setConfigError('')
        }
        const realmCapPayload = () => {
          const caps = {}
          for (const [realm, text] of Object.entries(realmCapDraft?.values ?? {})) {
            const millions = Number(String(text).trim())
            if (!Number.isFinite(millions) || millions <= 0) continue
            caps[realm] = Math.round(millions * 1e6)
          }
          return caps
        }
        const saveRealmCaps = async () => {
          if (realmCapDraft === null) return
          const providerName = realmCapDraft.provider
          const caps = realmCapPayload()
          if (Object.keys(caps).length === 0) {
            setConfigError(translate('quota.realmCap.invalid'))
            return
          }
          setRealmCapSaving(true)
          setConfigError('')
          try {
            const res = await rpcCall('quota-realm-caps', { provider: providerName, caps })
            if (res?.ok !== true) {
              setConfigError(translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            setRealmCapDraft(null)
            // 分母变了：宿主节流里缓存的是旧口径窗口，必须再打一次上游才会按新分母归一。
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          } finally {
            setRealmCapSaving(false)
          }
        }
        const resetRealmCaps = async (providerName) => {
          setConfigError('')
          try {
            const res = await rpcCall('quota-realm-caps', { provider: providerName, clear: true })
            if (res?.ok !== true) {
              setConfigError(translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            setRealmCapDraft(null)
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        // 卡片排序、显隐与 1/2 格列宽：localStorage 名单驱动展示序，后端统一配置多端同步；
        // 新供应商自然排末尾。编辑模式与概览页同款：顶部紧凑芯片工具条 + 卡片顶栏拖拽/宽度/前后移/隐藏。
        const [quotaRef, quotaWidth] = useElementWidth()
        const [cardOrder, setCardOrder] = useState(readQuotaCardOrder)
        const [cardHidden, setCardHidden] = useState(readQuotaCardHidden)
        const [cardSpans, setCardSpans] = useState(readQuotaCardSpans)
        const [localEditing, setLocalEditing] = useState(false)
        const reorderMode = editing ?? localEditing
        const setReorderMode = onEditingChange ?? setLocalEditing
        // 已适配的暂停卡仍保留；未适配或已删除的卡收进底部「手动适配」行。
        const rawAdaptedRows = providers.filter((row) => row.adapted === true)
        const canEdit = rawAdaptedRows.length >= 2
        useEffect(() => {
          onCanEditChange?.(canEdit)
          if (!canEdit) setReorderMode(false)
        }, [canEdit])
        const [cardsSavedTip, setCardsSavedTip] = useState(false)
        const quotaDrag = useRef(null)
        const [quotaDragId, setQuotaDragId] = useState(null)
        const [quotaDropId, setQuotaDropId] = useState(null)
        const [quotaDragOrder, setQuotaDragOrder] = useState(null)
        const quotaGripRefs = useRef({})
        const quotaFocusGripId = useRef(null)
        const cardsSavedTipTimer = useRef(null)
        useEffect(() => () => {
          if (cardsSavedTipTimer.current !== null) cardsSavedTipTimer.current()
          cardsSavedTipTimer.current = null
          const activeDrag = quotaDrag.current
          quotaDrag.current = null
          releaseDragCapture(activeDrag)
        }, [])
        useEffect(() => {
          const id = quotaFocusGripId.current
          if (id === null) return
          quotaFocusGripId.current = null
          quotaGripRefs.current[id]?.focus?.()
        }, [cardOrder])
        useEffect(() => {
          if (!reorderMode) {
            const activeDrag = quotaDrag.current
            quotaDrag.current = null
            releaseDragCapture(activeDrag)
            setQuotaDragId(null)
            setQuotaDropId(null)
            setQuotaDragOrder(null)
          }
        }, [reorderMode])
        useEffect(() => {
          if (quotaDragId === null || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
          const onKeyDown = (e) => {
            if (e.key !== 'Escape' || !quotaDrag.current) return
            e.preventDefault()
            const activeDrag = quotaDrag.current
            quotaDrag.current = null
            releaseDragCapture(activeDrag)
            setQuotaDragId(null)
            setQuotaDropId(null)
            setQuotaDragOrder(null)
          }
          window.addEventListener('keydown', onKeyDown)
          return () => window.removeEventListener('keydown', onKeyDown)
        }, [quotaDragId])
        const activeCardOrder = quotaDragOrder || cardOrder
        const adaptedRows = applyQuotaCardOrder(rawAdaptedRows, activeCardOrder)
        const hiddenCardSet = new Set(cardHidden)
        const visibleCardRows = adaptedRows.filter((row) => !hiddenCardSet.has(row.provider))
        // 额度页一行最多两格：1 格卡半行、2 格卡整行；宽屏不再切出第三列。
        const quotaMaxCols = quotaWidth >= 724 ? 2 : quotaWidth > 0 ? 1 : 0
        const hasSpan2Visible = visibleCardRows.some((row) => cardSpans[row.provider] === 2)
        const editingWidths = reorderMode && canEdit
        const quotaGridCols = !editingWidths && quotaMaxCols >= 2
          ? (!hasSpan2Visible && visibleCardRows.length > 0 && visibleCardRows.length < quotaMaxCols ? visibleCardRows.length : quotaMaxCols)
          : quotaMaxCols
        const isQuotaMultiCol = quotaGridCols >= 2
        // 逐行计算每张可见卡片的实际跨列：固定按两格栅格排布，1 格占半行、2 格占整行，
        // 仅浏览时补满孤卡，编辑时保留空位；展开配置时始终整行铺满。
        const quotaRowWidths = cardRowWidths(visibleCardRows.map(row => row.provider), 2, editingWidths,
          id => advancedOpen === id || cardSpans[id] === 2 ? 2 : 1)
        // 仅用户点击触发。复用单渠道防重入与冷却，全部受理后只补读一次快照。
        const batchId = 'quota-batch'
        const batchPhase = refreshPhaseOf(batchId)
        const refreshable = visibleCardRows.filter(row => canRefreshQuotaRow(row) && refreshPhaseOf(`quota-refresh-${row.provider}`) !== 'spinning')
        const refreshVisible = () => runRefreshFeedback(batchId, async () => {
          setConfigError('')
          return refreshQuotaRows(refreshable, row => runRefreshFeedback(`quota-refresh-${row.provider}`,
            () => refreshProvider(row.provider, true), { failureMessage: translate('quota.refresh.failed') }), translate)
        }, { disabled: !refreshable.length || quotaCardPending !== null })
        const candidateRows = providers.filter((row) => row.adapted !== true)
        const quotaSelectStyle = { fontSize: '12px', padding: '3px 6px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)' }
        const showCardsSavedTip = () => {
          setCardsSavedTip(true)
          if (cardsSavedTipTimer.current !== null) cardsSavedTipTimer.current()
          cardsSavedTipTimer.current = serviceTimer.timeout(() => {
            cardsSavedTipTimer.current = null
            setCardsSavedTip(false)
          }, 2000)
        }
        const commitCards = (order, hidden, spans = cardSpans) => {
          const cleanSpans = {}
          if (spans && typeof spans === 'object') {
            for (const [key, val] of Object.entries(spans)) if (val === 2) cleanSpans[key] = 2
          }
          setCardOrder(order)
          setCardHidden(hidden)
          setCardSpans(cleanSpans)
          commitQuotaCards(order, hidden, cleanSpans)
        }
        // 顶部芯片条保持快照原始顺序，下方拖拽卡片时芯片不跳动；排序操作基于完整记忆序。
        const chipCardItems = rawAdaptedRows.map((row) => ({ id: row.provider, label: row.displayName || row.provider }))
        const persistedOrderedNames = applyQuotaCardOrder(rawAdaptedRows, cardOrder).map((row) => row.provider)
        const reorderQuotaOrderList = (orderList, fromId, toId) => {
          if (!fromId || !toId || fromId === toId) return orderList
          const next = orderList.slice()
          const idxFrom = next.indexOf(fromId)
          const idxTo = next.indexOf(toId)
          if (idxFrom < 0 || idxTo < 0) return orderList
          next.splice(idxFrom, 1)
          next.splice(idxTo, 0, fromId)
          return next
        }
        const moveQuotaCard = (providerName, delta) => {
          const visibleIds = visibleCardRows.map((row) => row.provider)
          const idx = visibleIds.indexOf(providerName)
          const targetId = visibleIds[idx + delta]
          if (idx < 0 || !targetId || targetId === providerName) return false
          const nextOrder = reorderQuotaOrderList(persistedOrderedNames, providerName, targetId)
          if (nextOrder === persistedOrderedNames) return false
          commitCards(nextOrder, cardHidden, cardSpans)
          return true
        }
        const setQuotaCardSpan = (providerName, span) => {
          if (span !== 1 && span !== 2) return
          const current = cardSpans[providerName] === 2 ? 2 : 1
          if (current === span) return
          const nextSpans = Object.assign({}, cardSpans)
          if (span === 2) nextSpans[providerName] = 2
          else delete nextSpans[providerName]
          commitCards(cardOrder, cardHidden, nextSpans)
        }
        const toggleCardVisible = (providerName) => {
          const next = new Set(cardHidden)
          if (next.has(providerName)) next.delete(providerName)
          else next.add(providerName)
          commitCards(persistedOrderedNames, Array.from(next), cardSpans)
        }
        const resetCardsConfig = () => {
          setCardOrder([])
          setCardHidden([])
          setCardSpans({})
          resetQuotaCards()
          showCardsSavedTip()
        }
        // 额度卡片实时拖拽排序（与概览同款指针捕获 + 防抖冷却 + 边缘滚动 + 取消还原）。
        const quotaScrollAncestor = (node) => {
          for (let cur = node && node.parentElement; cur; cur = cur.parentElement) {
            if (!(cur.scrollHeight > cur.clientHeight)) continue
            const root = typeof document !== 'undefined' && cur === document.scrollingElement
            if (root || (typeof getComputedStyle === 'function' && /auto|scroll/.test(getComputedStyle(cur).overflowY))) return cur
          }
          return null
        }
        const quotaGridTarget = (e, scroll) => {
          const grid = e.currentTarget
          if (!grid || typeof grid.getBoundingClientRect !== 'function' || !grid.children) return null
          const bounds = grid.getBoundingClientRect()
          const { clientX: x, clientY: y } = e
          if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null
          if (scroll) {
            const scroller = quotaScrollAncestor(grid)
            const frame = scroller ? scroller.getBoundingClientRect() : null
            if (frame && scroller.scrollHeight > scroller.clientHeight) {
              if (y < frame.top + 48) scroller.scrollTop -= 14
              else if (y > frame.bottom - 48) scroller.scrollTop += 14
            }
          }
          let nearest = null
          let distance = Number.POSITIVE_INFINITY
          for (const cell of grid.children) {
            const id = cell.dataset?.quotaProvider
            if (!id) continue
            const rect = cell.getBoundingClientRect()
            const gap = Math.max(rect.left - x, x - rect.right, rect.top - y, y - rect.bottom, 0)
            if (gap < distance) { nearest = id; distance = gap }
            if (gap === 0) break
          }
          return nearest
        }
        const startQuotaCardDrag = (id, e) => {
          if (e.button !== 0 || e.isPrimary === false || quotaDrag.current) return
          const grid = typeof e.currentTarget?.closest === 'function' ? e.currentTarget.closest('.dshsvc-quota-grid') : null
          if (!grid) return
          if (typeof grid.setPointerCapture === 'function') {
            try { grid.setPointerCapture(e.pointerId) } catch (_) {}
          }
          e.preventDefault()
          const initialOrder = persistedOrderedNames.slice()
          quotaDrag.current = {
            id,
            pointerId: e.pointerId,
            captureEl: grid,
            x: e.clientX,
            y: e.clientY,
            moved: false,
            initialOrder,
            previewOrder: initialOrder,
            cooldown: null,
          }
          setQuotaDragId(id)
        }
        const moveQuotaCardDrag = (e) => {
          const drag = quotaDrag.current
          if (!drag || drag.pointerId !== e.pointerId) return
          if (!drag.moved && Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < 4) return
          drag.moved = true
          e.preventDefault()
          const target = quotaGridTarget(e, true)
          setQuotaDropId(target)
          if (!target || target === drag.id) {
            if (target === null) drag.cooldown = null
            return
          }
          if (drag.cooldown && drag.cooldown.id === target) {
            if (Math.hypot(e.clientX - drag.cooldown.x, e.clientY - drag.cooldown.y) < 28) return
          }
          const nextOrder = reorderQuotaOrderList(drag.previewOrder, drag.id, target)
          if (nextOrder !== drag.previewOrder) {
            drag.previewOrder = nextOrder
            drag.cooldown = { id: target, x: e.clientX, y: e.clientY }
            setQuotaDragOrder(nextOrder)
          }
        }
        const finishQuotaCardDrag = (e, commit) => {
          const drag = quotaDrag.current
          if (!drag || drag.pointerId !== e.pointerId) return
          quotaDrag.current = null
          releaseDragCapture(drag)
          setQuotaDragId(null)
          setQuotaDropId(null)
          setQuotaDragOrder(null)
          if (!commit || !drag.moved) return
          let finalOrder = drag.previewOrder
          if (finalOrder === drag.initialOrder) {
            const fallbackTarget = quotaGridTarget(e, false)
            if (fallbackTarget && fallbackTarget !== drag.id) {
              finalOrder = reorderQuotaOrderList(drag.initialOrder, drag.id, fallbackTarget)
            }
          }
          if (finalOrder !== drag.initialOrder) {
            commitCards(finalOrder, cardHidden, cardSpans)
          }
        }
        const QUOTA_DRAG_IGNORE_SELECTOR = 'button,a,input,select,textarea,summary,[role="button"],[role="switch"]'
        const quotaCardSurfaceDragProps = (id) => ({
          onPointerDown: (e) => {
            if (e.target && typeof e.target.closest === 'function' && e.target.closest(QUOTA_DRAG_IGNORE_SELECTOR)) return
            startQuotaCardDrag(id, e)
          },
        })
        const quotaCardGripProps = (id) => ({
          onPointerDown: (e) => {
            e.stopPropagation?.()
            startQuotaCardDrag(id, e)
          },
          onKeyDown: (e) => {
            const delta = (e.key === 'ArrowUp' || e.key === 'ArrowLeft') ? -1
              : (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : 0
            if (delta === 0) return
            e.preventDefault()
            if (moveQuotaCard(id, delta)) quotaFocusGripId.current = id
          },
        })

        // 手动适配行（未适配/已停用的候选供应商）的选择状态；拆成两个独立 state 避免对象草稿接力更新。
        const [addProvider, setAddProvider] = useState('')
        const [addKind, setAddKind] = useState('')
        const resetInputStyle = { ...quotaSelectStyle, width: '100%', minWidth: 0, boxSizing: 'border-box' }
        const resetField = (label, control) => React.createElement('label', {
          style: { display: 'grid', gap: '4px', minWidth: 0, fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
        }, translate(`quota.resetCard.${label}`), control)
        const resetChange = (key) => (event) => {
          const value = event.target.value
          setCardDraft((draft) => ({ ...draft, [key]: value }))
        }
        const resetInput = (key, label, type, props = {}) => resetField(label, React.createElement('input', {
          type, 'data-testid': `quota-reset-input-${key}`, value: cardDraft[key], onChange: resetChange(key),
          style: resetInputStyle, disabled: resetCardSaving, ...props,
        }))
        // 顶层页块用工厂级 `svcCardStyle()`（同为设置页左列快捷入口的 `RestartSection` 一致）：
        // 上内边距让标题贴住 tab-panel 内容顶，页内首块不再各自写 marginTop。
        // 注意 `RemoteQuotaCard` 还被设置页左列快捷入口直接复用（`renderContent` 原样挂进
        // `settings.section` 槽位、外层无包裹），`card` 的 padding/margin 在两个场景下都成立。
        return React.createElement('div', { 'data-testid': 'remote-quota-card', style: svcCardStyle() },
          configError !== '' ? React.createElement('p', { 'data-testid': 'quota-config-error', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, configError) : null,
          React.createElement('div', {
            'data-testid': 'quota-surface-region',
            ref: quotaRef,
            'data-quota-cols': quotaGridCols > 0 ? String(quotaGridCols) : undefined,
            'data-arrange': reorderMode && adaptedRows.length >= 2 ? 'true' : undefined,
            style: { background: 'transparent', padding: 0 },
          },
            // 「自定义卡片」开关（≥2 张已适配卡才显示，打开后呈现紧凑芯片工具条与卡片顶栏控件）。
            ...(adaptedRows.length >= 2
              ? [React.createElement('div', { key: 'quota-reorder-row', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', justifyContent: 'flex-end', margin: '0 0 14px' } },
                batchPhase === 'error' ? React.createElement('span', { role: 'alert', style: { color: 'var(--dsh-svc-danger)', overflowWrap: 'anywhere' } }, refreshMessageOf(batchId)) : null,
                refreshButtonNode({
                  testId: 'quota-refresh-visible',
                  title: translate('quota.refreshAllHint'),
                  ariaLabel: translate('quota.refreshAll'),
                  busy: batchPhase === 'spinning',
                  disabled: (!refreshable.length && batchPhase !== 'spinning') || quotaCardPending !== null,
                  phase: batchPhase,
                  failureMessage: refreshMessageOf(batchId),
                  onClick: refreshVisible,
                  translate,
                }),
                onEditingChange ? null : React.createElement('button', {
                  type: 'button',
                  'data-testid': 'quota-reorder-toggle',
                  'aria-expanded': String(reorderMode),
                  title: translate('quota.reorder'),
                  onClick: () => setReorderMode(!reorderMode),
                  className: 'dshsvc-overview-customize-btn',
                }, customizeGridGlyph(), translate('quota.reorder')))]
            : []),
          reorderMode && adaptedRows.length >= 2
            ? React.createElement('div', {
                'data-testid': 'quota-card-order-panel',
                className: 'dshsvc-overview-customize-bar',
              },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                React.createElement('div', { style: { minWidth: 0, flex: '1 1 220px' } },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    React.createElement('span', { 'data-testid': 'quota-card-order-title', style: { fontSize: '13px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('quota.order.title')),
                    React.createElement('span', { style: svcBadgeStyle('info') }, `${visibleCardRows.length} / ${chipCardItems.length}`)),
                  React.createElement('div', { style: { marginTop: '2px', fontSize: '11.5px', lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' } }, translate('quota.order.hint'))),
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                  cardsSavedTip ? React.createElement('span', {
                    'data-testid': 'quota-card-order-saved',
                    style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
                  }, '✓ ' + translate('config.navOrder.saved')) : null,
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'quota-card-order-reset',
                    onClick: resetCardsConfig,
                    className: svcButtonClass('ghost', 'sm'),
                  }, translate('overview.customize.reset')),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'quota-card-order-done',
                    onClick: () => setReorderMode(false),
                    className: svcButtonClass('primary', 'sm'),
                  }, translate('overview.customize.done')))),
              React.createElement('div', {
                'data-testid': 'quota-card-order-list',
                className: 'dshsvc-overview-widget-chips',
              }, chipCardItems.map((item) => {
                const isVisible = !hiddenCardSet.has(item.id)
                const providerIcon = features.modelProviderIcons === false
                  ? null
                  : modelIconNode(item.id, 14, { flexShrink: 0 })
                return React.createElement('div', {
                  key: item.id,
                  'data-testid': 'quota-card-order-item-' + item.id,
                  className: 'dshsvc-overview-widget-chip',
                  'data-enabled': isVisible ? 'true' : 'false',
                },
                  React.createElement('button', {
                    type: 'button',
                    role: 'switch',
                    'aria-checked': isVisible,
                    'aria-label': item.label,
                    title: translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                    'data-testid': 'quota-card-order-toggle-' + item.id,
                    className: 'dshsvc-overview-widget-chip-btn',
                    onClick: (e) => { e?.stopPropagation?.(); toggleCardVisible(item.id) },
                  },
                    React.createElement('span', { className: 'dshsvc-chip-icon', 'aria-hidden': 'true', style: { display: 'inline-flex', alignItems: 'center', flexShrink: 0 } },
                      providerIcon || React.createElement(TabIcon, { name: 'quota' })),
                    React.createElement('span', null, item.label)))
              })))
            : null,
          adaptedRows.length === 0
            ? React.createElement('p', { style: hint }, translate('quota.noAdapted'))
            : visibleCardRows.length === 0
              ? React.createElement('p', { 'data-testid': 'quota-cards-all-hidden', style: hint }, translate('quota.order.allHidden'))
              : React.createElement('div', { 'data-testid': 'quota-card-list', className: 'dshsvc-quota-grid',
                  ...(reorderMode ? gridDragProps(quotaDragId, moveQuotaCardDrag, finishQuotaCardDrag) : {}),
                },
                visibleCardRows.map((row, index) => {
                   const nameNode = React.createElement('span', { style: { fontWeight: 650, fontSize: '14.5px', lineHeight: '20px', minWidth: 0, overflowWrap: 'anywhere' } },
                    // 渠道名前的厂家小图标：与对话框同源解析（mono mask / 彩色 background），
                    // 未命中渠道返回 null 不渲染、不占位；inline-block 参与行内排版，长名照常折行。
                    // 与对话框同受 modelProviderIcons 开关管辖（关闭即全量摘除，卡片不留半截装饰）。
                    features.modelProviderIcons === false
                      ? null
                      : modelIconNode(row.provider, 18, { verticalAlign: '-3px', marginRight: '7px' }, `quota-provider-icon-${row.provider}`),
                    // 官网用量页链接（用户点名）：宿主按 kind 下发 usageUrl 时，展示名本身即外链。
                    !reorderMode && typeof row.usageUrl === 'string' && row.usageUrl !== ''
                      ? React.createElement('a', {
                          'data-testid': `quota-usage-link-${row.provider}`,
                          href: row.usageUrl,
                          target: '_blank',
                          rel: 'noreferrer',
                          title: translate('quota.usageLink'),
                          style: { color: 'var(--dsw-alias-brand-primary)' },
                        }, row.displayName || row.provider)
                      : (row.displayName || row.provider),
                    row.kindSource === 'auto'
                      ? React.createElement('span', {
                          'data-testid': `quota-auto-tag-${row.provider}`,
                          style: svcBadgeStyle('neutral', { marginLeft: '6px', verticalAlign: 'middle' }),
                        }, translate('quota.kindAuto'))
                      : null)
                  const windows = Array.isArray(row.windows) ? row.windows : []
                  const isAdvanced = advancedOpen === row.provider
                  const enabled = row.enabled !== false
                  const grant = row.grant !== null && typeof row.grant === 'object' ? row.grant : null
                  const grantState = grant?.state
                  const needsEnable = grantState === 'required'
                  const grantTarget = grantTargetText(grant?.target)
                  const scope = { purpose: 'quota', provider: String(grant?.provider ?? row.provider), ref: String(grant?.ref ?? ''), target: String(grant?.target ?? ''), kind: String(grant?.kind ?? '') }
                  const previewKey = JSON.stringify([row.provider, scope])
                  const reviewing = grantState === 'required' && quotaPreview === previewKey
                  const grantLabel = grantState === 'granted'
                    ? translate('quota.grant.granted', { ref: String(grant.ref ?? ''), target: grantTarget })
                    : reviewing ? translate('quota.grant.preview', { ref: scope.ref, target: grantTarget })
                      : grantState === 'required' ? translate('quota.grant.required')
                      : grantState === 'missing' ? translate('quota.grant.missing') : ''
                  const grantNodes = grant === null || grantState === 'missing' ? [] : [React.createElement('div', {
                    key: 'cred-grant', 'data-testid': `quota-grant-${row.provider}`,
                    style: { flexBasis: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0, ...(reviewing ? { padding: '12px', borderRadius: 'var(--dsh-svc-radius-control)', background: 'var(--dsh-svc-content-bg)' } : {}), fontSize: reviewing ? '13px' : '12px', lineHeight: reviewing ? '20px' : '18px', color: reviewing ? 'var(--dsh-svc-text)' : 'var(--dsh-svc-text-muted)' },
                  },
                  React.createElement('span', { 'data-testid': `quota-grant-state-${row.provider}`, role: 'status', style: { minWidth: 0, flexBasis: reviewing ? '100%' : 'auto', overflowWrap: 'anywhere' } }, grantLabel
                    + ((isAdvanced && !reviewing) && typeof grant.independent === 'boolean' ? ` · ${translate(grant.independent === true ? 'quota.grant.independent' : 'quota.grant.shared')}` : '')),
                  reviewing ? React.createElement('button', {
                    type: 'button', 'data-testid': `quota-grant-cancel-${row.provider}`, disabled: credGrantBusy,
                    onClick: () => setQuotaPreview(null), className: svcButtonClass('ghost', 'sm'),
                  }, translate('quota.grant.cancel')) : null,
                  enabled && needsEnable && scope.ref && grantTarget !== '—' ? React.createElement('button', {
                    type: 'button', 'data-testid': `quota-grant-${reviewing ? 'confirm' : 'allow'}-${row.provider}`, disabled: credGrantBusy,
                    onClick: () => {
                      if (!reviewing) { setCredGrantError(null); setQuotaPreview(previewKey); return }
                      setQuotaPreview(null)
                      void grantCredential(row.provider, scope)
                    }, className: svcButtonClass(reviewing ? 'primary' : 'brandGhost', 'sm'),
                  }, translate(reviewing ? 'quota.grant.confirm' : 'quota.grant.allow')) : null,
                  (isAdvanced || reviewing) && grant.independent !== true ? React.createElement('button', {
                    type: 'button', 'data-testid': `quota-cred-independent-${row.provider}`, disabled: credGrantBusy,
                    onClick: () => { setQuotaPreview(null); setAdvancedOpen(row.provider); openCredEditor(row) }, className: svcButtonClass('brandGhost', 'sm'),
                  }, translate('quota.grant.useIndependent')) : null,
                  grantState === 'granted' ? React.createElement('button', {
                    type: 'button', 'data-testid': `quota-grant-revoke-${row.provider}`, disabled: credGrantBusy,
                    onClick: () => { if (credGrantRevokeArmed !== row.provider) { setCredGrantRevokeArmed(row.provider); return } setCredGrantRevokeArmed(false); void revokeCredentialGrant(row.provider) },
                    className: svcButtonClass(credGrantRevokeArmed === row.provider ? 'danger' : 'dangerGhost', 'sm'),
                  }, translate(credGrantRevokeArmed === row.provider ? 'quota.grant.revokeConfirm' : 'quota.grant.revoke')) : null,
                  grantState === 'granted' && credGrantRevokeArmed === row.provider ? React.createElement('button', {
                    type: 'button', 'data-testid': `quota-grant-revoke-cancel-${row.provider}`, className: svcButtonClass('ghost', 'sm'),
                    onClick: () => setCredGrantRevokeArmed(false),
                  }, translate('quota.grant.cancel')) : null,
                  credGrantError?.provider === row.provider ? React.createElement('span', { role: 'alert', 'data-testid': `quota-grant-error-${row.provider}`, style: { flexBasis: '100%', color: 'var(--dsw-alias-state-error-primary)' } }, credGrantError.message) : null)]
                  // 账号 slug（CLIProxyAPI codex 账号块的 testid 后缀）：纯展示用稳定键，与宿主侧同规则。
                  const accountSlugOf = (account, index) => String(account).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `acct-${index}`
                  // 每个窗口三段式：标签+百分比 / 进度条 / 重置单独一行；文本窗口（余额）只有一行（renderQuotaWindowRow 统一渲染）。
                  const windowBlocks = windows.map((window) => renderQuotaWindowRow(window, translate, row.provider, true))
                                    // 手录重置卡（v0.19 过渡方案；v0.20 免次数、可多条）：每条一行，
                  // 行首卡片图标 + 标题/到期两段；「移除」只在展开「配置」区后出现（平时不挂删除钮）。
                  // 账号级（v1.9.1）：CLIProxyAPI 一行多账号，card.account 标明归属；缺省 = provider 级。
                  const resetCardsAll = Array.isArray(row.resetCards) ? row.resetCards : []
                  const providerLevelResetCards = resetCardsAll.filter((card) => quotaAccountName(card.account) === '')
                  // 仅合并同一归属下的展示项。进入配置后恢复逐卡操作，保留原始 id。
                  const resetBatches = (cards) => {
                    const batches = new Map()
                    cards.forEach((card, index) => {
                      const key = isAdvanced ? index : JSON.stringify([card.label || '', card.expiresAt || ''])
                      const batch = batches.get(key)
                      if (batch) batch.count++
                      else batches.set(key, { card, index, count: 1 })
                    })
                    return [...batches.values()]
                  }
                  const renderResetCards = (batches, showOwner = false) => batches.length === 0 ? null : React.createElement('div', {
                    key: 'reset-cards', style: { display: 'flex', flexWrap: 'wrap', gap: '6px', minWidth: 0 },
                  }, batches.map(({ card, index: cardIndex, count }) => {
                    const content = resetCardContent(card, translate)
                    const cardId = typeof card.id === 'string' && card.id !== '' ? card.id : `idx-${cardIndex}`
                    const accountSuffix = (showOwner || isAdvanced) && card.account ? ` · ${card.account}` : ''
                    return React.createElement('div', {
                      key: cardId,
                      'data-testid': `quota-reset-card-${row.provider}-${cardId}`,
                      title: card.account || undefined,
                      style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box', padding: '4px 8px', borderRadius: '7px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)', fontSize: '11px', lineHeight: '16px', color: content.textColor },
                    },
                    // 行首卡片图标：与「刷新」同为 12px stroke 线性图标；染色成绿色（类别锚点，
                    // 见 `resetCardContent`），过期时转警示色，与文字颜色解耦。
                    React.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: content.iconColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0 } },
                      React.createElement('rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }),
                      React.createElement('line', { x1: 2, y1: 10, x2: 22, y2: 10 })),
                    React.createElement('span', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px', minWidth: 0, overflowWrap: 'anywhere' } },
                      React.createElement('span', { style: { fontWeight: 600, color: content.expired ? 'inherit' : 'var(--dsw-alias-label-primary)' } }, `${content.title}${count > 1 ? ` ×${count}` : ''}${accountSuffix}`),
                      content.expiry !== '' ? React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, content.expiry) : null),
                    // 移除钮只在「配置」展开时渲染：平时卡片行是纯展示，避免常驻破坏性按钮。
                    isAdvanced
                      ? React.createElement('button', {
                          type: 'button',
                          'data-testid': `quota-remove-${row.provider}-${cardId}`,
                          onClick: () => removeResetCard(row.provider, cardId),
                          className: svcButtonClass('dangerGhost', 'xs'),
                          style: { flexShrink: 0, whiteSpace: 'nowrap' },
                        }, translate('quota.resetCard.remove'))
                      : null)
                  }))
                  const resetCardNodes = renderResetCards(resetBatches(orderResetCardsByNearest(providerLevelResetCards)))
                  // 账号级卡按账号归集：账号块的成员是「窗口里的账号」∪「已有卡的账号」——
                  // 只看窗口会让刚保存（行回到 refreshing、暂无窗口）或查询失败的账号卡无处可挂，
                  // 表现为「添加成功但卡片不显示」。
                  const accountCardsByKey = new Map()
                  for (const card of resetCardsAll) {
                    const account = quotaAccountName(card.account)
                    if (account === '') continue
                    if (!accountCardsByKey.has(account)) accountCardsByKey.set(account, [])
                    accountCardsByKey.get(account).push(card)
                  }
                  const accountCardKeys = [...accountCardsByKey.keys()]
                  // 账号块里的重置卡：**默认只显示最近要到期的那张**，其余折叠在「另有 N 张」后面
                  // （与圆环弹窗同款规则，避免多账号下每张卡的旧卡铺满页面）。
                  const accountResetCardNodes = (account, slug, showOwner) => {
                    const cards = orderResetCardsByNearest(accountCardsByKey.get(account) ?? [])
                    const key = quotaResetGroupKey(row.provider, account)
                    const expanded = expandedResetGroups.has(key)
                    const batches = resetBatches(cards)
                    const shown = expanded || isAdvanced ? batches : batches.slice(0, 1)
                    const hidden = cards.length - shown.reduce((sum, batch) => sum + batch.count, 0)
                    return [
                      renderResetCards(shown, showOwner),
                      hidden > 0
                        ? React.createElement('button', {
                            key: 'reset-more',
                            type: 'button',
                            'data-testid': `quota-reset-more-${row.provider}-${slug}`,
                            onClick: () => toggleResetGroup(key),
                            style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-brand-primary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                          }, translate('quota.resetCard.more', { count: hidden }))
                        : null,
                      !isAdvanced && expanded && batches.length > 1
                        ? React.createElement('button', {
                            key: 'reset-less',
                            type: 'button',
                            'data-testid': `quota-reset-less-${row.provider}-${slug}`,
                            onClick: () => toggleResetGroup(key),
                            style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                          }, translate('quota.resetCard.less'))
                        : null,
                    ]
                  }
                  // 单个账号块的渲染：窗口行（可空）→ 该账号的重置卡。
                  const renderAccountBlock = (account, slug, windowNodes) => React.createElement('div', {
                    key: account,
                    'data-testid': `quota-cpa-account-${row.provider}-${slug}`,
                    style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
                  },
                  windowNodes.length > 0
                    ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, windowNodes)
                    : null,
                  ...accountResetCardNodes(account, slug, windowNodes.length === 0))
                  const inputStyle = { fontSize: '12px', padding: '3px 6px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', width: '130px' }

                  let body
                  // 无窗口可渲染时的兜底：账号级卡不能因为没有窗口就消失（刚保存的行会短暂处于
                  // refreshing/无窗口状态；查询失败的行也拿不到窗口）。有账号卡则先渲染它们的块。
                  const accountOnlyBody = () => {
                    if (accountCardKeys.length === 0) return null
                    return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      accountCardKeys.map((account, accountIndex) => renderAccountBlock(account, accountSlugOf(account, accountIndex), [])))
                  }
                  if (row.refreshing === true && windows.length === 0) {
                    body = React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.refreshing')),
                      accountOnlyBody())
                  } else if (row.errorCode !== undefined && !(grantState === 'required' && row.errorCode === 'credential-missing') && windows.length === 0) {
                    body = React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      React.createElement('span', { 'data-testid': `quota-error-${row.provider}`, style: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' } },
                        quotaErrorLine(row, translate)),
                      accountOnlyBody())
                  } else if (windows.length > 0) {
                    // CLIProxyAPI 的 Codex 分区按账号切块；已有卡但没有窗口的账号也要成块。
                    const accountBlockFor = (group) => {
                      const byAccount = []
                      const indexByAccount = new Map()
                      for (const window of group.windows) {
                        const account = quotaAccountName(window.label)
                        let slot = indexByAccount.get(account)
                        if (slot === undefined) {
                          slot = byAccount.length
                          indexByAccount.set(account, slot)
                          byAccount.push({ account, windows: [] })
                        }
                        byAccount[slot].windows.push(window)
                      }
                      // 有卡无窗口的账号补在窗口账号之后（保持窗口序在前）。
                      for (const account of accountCardKeys) {
                        if (indexByAccount.has(account)) continue
                        indexByAccount.set(account, byAccount.length)
                        byAccount.push({ account, windows: [] })
                      }
                      return byAccount.map((entry, accountIndex) => renderAccountBlock(
                        entry.account,
                        accountSlugOf(entry.account, accountIndex),
                        entry.windows.map((window) => renderQuotaWindowRow(window, translate, row.provider, true, true)),
                      ))
                    }
                    const cpaGroups = row.kind === 'cliproxy' ? groupWindowsByFamily(windows) : null
                    if (cpaGroups && accountCardKeys.length > 0 && !cpaGroups.some(({ family }) => family === 'codex')) {
                      cpaGroups.push({ family: 'codex', windows: [] })
                    }
                    if (cpaGroups && cpaGroups.length > 0) {
                      body = React.createElement('div', {
                        'data-testid': `quota-card-families-${row.provider}`,
                        className: 'dshsvc-quota-families',
                      },
                        cpaGroups.map((group, groupIndex) => {
                          const accountBlocks = group.family === 'codex' ? accountBlockFor(group) : null
                          return React.createElement('div', {
                            key: `family-${group.family}`,
                            'data-testid': `quota-card-family-${row.provider}-${group.family}`,
                            style: {
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '6px',
                              marginTop: groupIndex === 0 ? '0' : '2px',
                              paddingTop: groupIndex === 0 ? '0' : '8px',
                              borderTop: groupIndex === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1)',
                            },
                          },
                            React.createElement('div', {
                              'data-testid': `quota-card-family-title-${row.provider}-${group.family}`,
                              style: {
                                fontSize: '11.5px',
                                fontWeight: 600,
                                color: 'var(--dsw-alias-label-secondary)',
                              },
                            }, translate('quota.family.' + group.family)),
                            // Codex 按账号切块，其余家族直接列出窗口；所有卡宽均纵排。
                            group.family === 'codex'
                              ? React.createElement('div', { className: 'dshsvc-quota-accounts' }, accountBlocks)
                              : React.createElement('div', {
                                  className: 'dshsvc-quota-windows',
                                },
                                  group.windows.map((window) => renderQuotaWindowRow(window, translate, row.provider, true, true))
                                )
                          )
                        })
                      )
                    } else {
                      body = React.createElement('div', { className: 'dshsvc-quota-windows' }, windowBlocks)
                    }
                  } else {
                    body = React.createElement(React.Fragment, null,
                      grantState === 'required' ? null : React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.empty')),
                      accountOnlyBody())
                  }
                  // 峰谷提示块（deepseek / zai-coding-cn，时段表见 QUOTA_PEAK_SCHEDULES）：
                  // 状态徽标 + 换挡倒计时 + 两段色带 + 规则说明行。
                  const peakSchedule = quotaPeakScheduleFor(row, windows)
                  const peakTimeline = peakSchedule !== null
                    ? React.createElement(QuotaPeakTimeline, { key: 'peak-timeline', showCaption: true, schedule: peakSchedule })
                    : null
                   const actionsOpen = quotaActionsOpen === row.provider
                   const fetchedAt = typeof row.fetchedAt === 'number' && Number.isFinite(row.fetchedAt) ? row.fetchedAt : null
                   const updatedText = fetchedAt !== null ? formatLocalDateTime(fetchedAt) : ''
                   const refreshAction = row.manualOnly === true ? translate('quota.refresh.manual') : translate('quota.refresh')
                   const refreshTitleText = updatedText !== '' ? `${refreshAction} · ${translate('quota.updated', { time: updatedText })}` : refreshAction
                   const refreshId = `quota-refresh-${row.provider}`
                   const refreshDisabled = !enabled || quotaCardPending === row.provider || batchPhase === 'spinning'
                   const staleWindows = windows.some((window) => window && window.stale === true)
                   const persistentTime = row.errorCode !== undefined || staleWindows
                   const pref = cardSpans[row.provider] === 2 ? 2 : 1
                   const isAutoFilled = quotaRowWidths.get(row.provider) === 1
                   const spanInfo = { pref, isAutoFilled, isFull: isAutoFilled || pref === 2 || advancedOpen === row.provider }
                   const cardLabel = row.displayName || row.provider
                   const stackNote = isQuotaMultiCol || quotaGridCols === 0 ? '' : translate('overview.card.spanStackNote')
                   const span1Title = translate(spanInfo.isAutoFilled && isQuotaMultiCol ? 'overview.card.span1AutoTitle' : 'overview.card.span1Title') + stackNote
                   const span2Title = translate(spanInfo.isAutoFilled && spanInfo.pref === 2 && isQuotaMultiCol ? 'quota.card.span2AutoTitle' : 'overview.card.span2Title') + stackNote
                   return React.createElement('div', Object.assign({
                     key: row.provider,
                     'data-quota-card': '',
                     'data-quota-provider': row.provider,
                     'data-quota-expanded': String(isAdvanced),
                     'data-span': spanInfo.isFull ? 'full' : 'half',
                     'data-span-pref': String(spanInfo.pref),
                     'data-span-auto': spanInfo.isAutoFilled ? 'true' : undefined,
                     'data-dragging': quotaDragId === row.provider ? 'true' : undefined,
                     'data-drop-target': quotaDropId === row.provider && quotaDragId !== row.provider ? 'true' : undefined,
                     'data-testid': `quota-provider-card-${row.provider}`,
                     style: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px 14px', borderRadius: 'var(--dsh-svc-radius-card)', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)' },
                   }, reorderMode && adaptedRows.length >= 2 ? quotaCardSurfaceDragProps(row.provider) : null),
                     ...(reorderMode && adaptedRows.length >= 2
                       ? [React.createElement('div', {
                           key: 'card-bar',
                           className: 'dshsvc-overview-card-bar',
                           'data-testid': `quota-card-bar-${row.provider}`,
                           style: { margin: '-12px -14px 0' },
                         },
                           React.createElement('button', Object.assign({
                             type: 'button',
                             className: 'dshsvc-overview-card-grip',
                             'data-testid': `quota-card-grip-${row.provider}`,
                             'aria-label': translate('overview.card.grip', { name: cardLabel }),
                             'aria-keyshortcuts': 'ArrowUp ArrowDown ArrowLeft ArrowRight',
                             ref: (node) => { quotaGripRefs.current[row.provider] = node },
                           }, quotaCardGripProps(row.provider)), '⋮⋮'),
                           React.createElement('span', { className: 'dshsvc-overview-card-title' }, cardLabel),
                           React.createElement('div', { className: 'dshsvc-overview-card-actions' },
                             React.createElement('div', {
                               className: 'dshsvc-overview-span-group',
                               role: 'group',
                               'aria-label': translate('overview.card.spanGroup', { name: cardLabel }),
                               'data-testid': `quota-card-span-${row.provider}`,
                             },
                               React.createElement('button', {
                                 type: 'button',
                                 className: 'dshsvc-overview-span-btn',
                                 'data-testid': `quota-card-span-1-${row.provider}`,
                                 'aria-pressed': spanInfo.pref === 1,
                                 title: span1Title,
                                 onClick: () => setQuotaCardSpan(row.provider, 1),
                               }, translate('overview.card.span1')),
                               React.createElement('button', {
                                 type: 'button',
                                 className: 'dshsvc-overview-span-btn',
                                 'data-testid': `quota-card-span-2-${row.provider}`,
                                 'aria-pressed': spanInfo.pref === 2,
                                 title: span2Title,
                                 onClick: () => setQuotaCardSpan(row.provider, 2),
                               }, translate('overview.card.span2'))),
                             React.createElement('button', {
                               type: 'button',
                               className: 'dshsvc-overview-card-action',
                               'data-testid': `quota-card-move-prev-${row.provider}`,
                               'aria-label': translate('overview.card.movePrev', { name: cardLabel }),
                               title: translate('overview.card.movePrev', { name: cardLabel }),
                               disabled: index === 0,
                               onClick: () => moveQuotaCard(row.provider, -1),
                             }, '↑'),
                             React.createElement('button', {
                               type: 'button',
                               className: 'dshsvc-overview-card-action',
                               'data-testid': `quota-card-move-next-${row.provider}`,
                               'aria-label': translate('overview.card.moveNext', { name: cardLabel }),
                               title: translate('overview.card.moveNext', { name: cardLabel }),
                               disabled: index === visibleCardRows.length - 1,
                               onClick: () => moveQuotaCard(row.provider, 1),
                             }, '↓'),
                             React.createElement('button', {
                               type: 'button',
                               className: 'dshsvc-overview-card-action',
                               'data-testid': `quota-card-hide-${row.provider}`,
                               'aria-label': translate('overview.card.hide', { name: cardLabel }),
                               title: translate('overview.card.hide', { name: cardLabel }),
                               onClick: () => toggleCardVisible(row.provider),
                             }, '×')))]
                       : []),
                     React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' } },
                      nameNode,
                       React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', flexShrink: 0 } },
                        // 排序与显隐统一收进上方管理面板（形状照搬设置栏标签页），
                        // 卡片头部不再常驻 ↑↓，避免「平时就挂着小钮」。
                        // 手动刷新：与概览共用 15px 单色图标与 28/36px 热区；在途旋转，
                        // 成功对勾约 1 秒，失败保留警示与原因；完整更新时间在提示里。
                        needsEnable ? null : refreshButtonNode({
                          testId: refreshId,
                          title: refreshTitleText,
                          ariaLabel: refreshAction,
                          busy: row.refreshing === true,
                          disabled: refreshDisabled,
                          phase: refreshPhaseOf(refreshId),
                          failureMessage: refreshMessageOf(refreshId) || translate('quota.refresh.failed'),
                          translate,
                          onClick: () => {
                            void runRefreshFeedback(refreshId, () => refreshProvider(row.provider), {
                              busy: row.refreshing === true,
                              disabled: refreshDisabled,
                              failureMessage: translate('quota.refresh.failed'),
                            })
                          },
                        }),
                         needsEnable && enabled ? null : React.createElement(SvcSwitch, {
                           testId: `quota-enabled-${row.provider}`, checked: enabled, disabled: quotaCardPending !== null,
                           ariaLabel: `${translate('quota.card.queryEnabled')} · ${row.displayName || row.provider}`,
                           title: translate(enabled ? 'quota.card.pause' : 'quota.card.resume'),
                           onClick: () => updateQuotaCard(row.provider, { enabled: !enabled }),
                         }),
                         React.createElement('div', {
                           ref: actionsOpen ? quotaActionsRef : undefined,
                           style: { position: 'relative' },
                           onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setQuotaActionsOpen(null) },
                           onKeyDown: (event) => {
                             if (!actionsOpen || event.key !== 'Escape') return
                             event.stopPropagation(); setQuotaActionsOpen(null)
                             event.currentTarget.querySelector('button')?.focus()
                           },
                         }, React.createElement('button', {
                           type: 'button', 'data-quota-card-menu': '', 'data-testid': `quota-actions-${row.provider}`, 'aria-expanded': actionsOpen,
                           'aria-label': `${translate('quota.card.actions')} · ${row.displayName || row.provider}`,
                           title: translate('quota.card.actions'), className: svcButtonClass('ghost', 'xs'), style: { minWidth: '24px', minHeight: '24px', border: 'none', color: 'var(--dsw-alias-label-secondary)' },
                           onClick: () => setQuotaActionsOpen(actionsOpen ? null : row.provider),
                         }, React.createElement('span', { style: { fontSize: '16px', lineHeight: 1 }, 'aria-hidden': true }, '⋯')), actionsOpen ? React.createElement('div', {
                           role: 'group', 'aria-label': translate('quota.card.actions'),
                           style: { position: 'absolute', top: 'calc(100% + 4px)', insetInlineEnd: 0, zIndex: 2, minWidth: '110px', display: 'grid', padding: '4px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-overlay)', boxShadow: '0 6px 18px var(--dsw-alias-bg-mask-drop)' },
                         }, React.createElement('button', {
                           type: 'button', 'data-testid': `quota-advanced-toggle-${row.provider}`, 'aria-expanded': isAdvanced,
                           className: svcButtonClass('ghost', 'xs'), style: { minHeight: '24px', whiteSpace: 'nowrap', borderColor: 'transparent' }, onClick: (event) => {
                             const trigger = event?.currentTarget?.parentElement?.previousElementSibling
                             setAdvancedOpen(isAdvanced ? null : row.provider); setQuotaActionsOpen(null)
                             if (isAdvanced) trigger?.focus()
                             else if (trigger) Promise.resolve().then(() => {
                               const config = trigger.closest('[data-quota-card]')?.querySelector('[data-quota-config-close]')
                               config?.focus()
                             })
                           },
                          }, translate(isAdvanced ? 'quota.card.closeConfig' : 'quota.advanced')),
                          row.kind === 'zai-coding-cn' || row.kind === 'cliproxy' ? React.createElement('button', {
                            type: 'button', 'data-testid': `quota-reset-menu-${row.provider}`, disabled: quotaCardPending !== null,
                            className: svcButtonClass('ghost', 'xs'), style: { minHeight: '24px', whiteSpace: 'nowrap', borderColor: 'transparent' }, onClick: (event) => {
                              event?.currentTarget?.parentElement?.previousElementSibling?.focus()
                              setQuotaActionsOpen(null)
                              openCardEditor(row)
                            },
                          }, `${translate('quota.resetCard.edit')}…`) : null,
                          React.createElement('button', {
                           type: 'button', 'data-testid': `quota-delete-${row.provider}`, disabled: quotaCardPending !== null,
                           className: svcButtonClass('dangerGhost', 'xs'), style: { minHeight: '24px', borderColor: 'transparent' }, onClick: (event) => {
                             event?.currentTarget?.parentElement?.previousElementSibling?.focus()
                             setQuotaActionsOpen(null); setQuotaCardError(null); setQuotaDeleteTarget(row)
                           },
                         }, translate('quota.card.delete'))) : null))),
                     enabled && fetchedAt !== null
                       ? React.createElement('span', {
                           'data-testid': `quota-updated-${row.provider}`,
                           className: 'dshsvc-quota-updated',
                           'data-persistent': String(persistentTime),
                           title: formatLocalDateTimeWithWeekday(fetchedAt),
                           style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
                         }, translate('quota.updated', { time: updatedText })) : null,
                     enabled ? body : React.createElement(React.Fragment, null,
                       React.createElement('span', { 'data-testid': `quota-paused-${row.provider}`, style: hint }, translate('quota.card.paused')),
                       accountOnlyBody()),
                     enabled && row.errorCode !== undefined && windows.length > 0
                       ? React.createElement('p', {
                           'data-testid': `quota-card-error-inline-${row.provider}`,
                           style: { ...hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)' },
                         }, quotaErrorLine(row, translate)) : null,
                     ...(enabled && peakTimeline !== null ? [peakTimeline] : []),
                     quotaDeleteTarget?.provider !== row.provider && quotaCardError?.provider === row.provider
                       ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, quotaCardError.text) : null,
                     ...(isAdvanced || (enabled && needsEnable) ? grantNodes : []),
                     isAdvanced ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '2px' } },
                       React.createElement('span', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } }, translate('quota.advanced')),
                       React.createElement('button', {
                         type: 'button', 'data-quota-config-close': '', className: svcButtonClass('ghost', 'xs'), style: { borderColor: 'transparent', whiteSpace: 'nowrap' },
                         onClick: (event) => { event?.currentTarget?.closest('[data-quota-card]')?.querySelector('[data-quota-card-menu]')?.focus(); setAdvancedOpen(null) },
                       }, translate('quota.card.closeConfig'))) : null,
                     ...(isAdvanced && (Array.isArray(row.credentialHints) && row.credentialHints.length > 0 || String(grant?.ref ?? '') !== '')
                      ? (() => {
                          const editingCred = credEditor !== null && credEditor.provider === row.provider
                          const hints = (Array.isArray(row.credentialHints) ? row.credentialHints : []).slice()
                          const grantRef = typeof grant?.ref === 'string' ? grant.ref : ''
                          if (grantRef !== '' && !hints.some((hint) => hint.name === grantRef)) {
                            hints.push({ name: grantRef, configured: grantState !== 'missing', writable: true, dedicated: grant.independent === true })
                          }
                          const preferredName = (hints.find((hint) => hint.configured === true) ?? hints[0])?.name ?? ''
                          const selectedName = hints.some((hint) => hint.name === credDraft.name) ? credDraft.name : preferredName
                          const selectedHint = hints.find((hint) => hint.name === selectedName)
                          // 已保存的凭据同样要有入口（密钥轮换 / 换账号 / 填错想改）：宿主对已适配行
                          // 一律下发 credentialHints，这里只按「有没有已配置的线索」切换入口文案。
                          const anyConfigured = hints.some((hint) => hint.configured === true)
                          return [editingCred
                            ? credConfirm !== null && credConfirm.provider === row.provider
                              ? React.createElement('div', { key: 'cred-confirm', role: 'group', 'data-testid': `quota-cred-confirm-${row.provider}`, style: { flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warning-primary)', background: 'var(--dsh-svc-card-bg)', fontSize: '12px' } },
                                  React.createElement('strong', null, translate(credConfirm.operation === 'set'
                                    ? (credConfirm.shared === true ? 'quota.credential.confirmSharedTitle' : 'quota.credential.confirmDedicatedSetTitle')
                                    : (credConfirm.shared === true ? 'quota.credential.confirmSharedClearTitle' : 'quota.credential.confirmDedicatedClearTitle'), { name: credConfirm.ref })),
                                  credConfirm.users.length > 0 ? React.createElement('ul', { 'data-testid': 'quota-cred-confirm-users', style: { margin: 0, paddingInlineStart: '18px' } }, credConfirm.users.map((user, index) => {
                                    const label = typeof user === 'string' ? user : [user?.label, user?.displayName, user?.route, user?.provider, user?.name, user?.ref, user?.id].find(value => typeof value === 'string' && value !== '')
                                    const prefix = ['quota', 'model', 'discovery'].includes(user?.kind) ? translate('quota.consumer.' + user.kind) + ' · ' : ''
                                    return React.createElement('li', { key: `user-${index}` }, prefix, label ?? translate('quota.grant.unknownUser'))
                                  })) : null,
                                  credConfirm.truncated ? React.createElement('span', null, translate('quota.consumer.truncated')) : null,
                                  credConfirm.externalConsumersUnknown ? React.createElement('span', { 'data-testid': 'quota-cred-confirm-external' }, translate('quota.credential.externalConsumers')) : null,
                                  React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                                    React.createElement('button', { type: 'button', 'data-testid': 'quota-cred-confirm-yes', disabled: credChangeBusy, className: svcButtonClass('danger', 'sm'), onClick: () => { if (credConfirm.operation === 'set') void saveCredential(row.provider, credConfirm); else void clearCredential(row.provider, credConfirm.ref, credConfirm) } }, translate(credConfirm.operation === 'set'
                                      ? (credConfirm.shared === true ? 'quota.credential.confirmShared' : 'quota.credential.confirmDedicatedSet')
                                      : (credConfirm.shared === true ? 'quota.credential.confirmShared' : 'quota.credential.confirmDedicatedClear'))),
                                    React.createElement('button', { type: 'button', 'data-testid': 'quota-cred-confirm-no', disabled: credChangeBusy, className: svcButtonClass('row', 'sm'), onClick: () => setCredConfirm(null) }, translate('quota.resetCard.cancel'))))
                              : React.createElement('div', { key: 'cred-editor', 'data-testid': `quota-cred-editor-${row.provider}`, style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-card-bg)' } },
                                grant !== null ? React.createElement('span', { style: { flexBasis: '100%', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.credential.independentHint')) : null,
                                grant !== null && !selectedHint?.dedicated ? React.createElement('label', { style: { flexBasis: '100%', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                                  React.createElement('input', {
                                    type: 'checkbox', 'data-testid': 'quota-cred-shared', checked: credDraft.shared === true,
                                    onChange: (event) => setCredDraft({ ...credDraft, shared: event.target.checked }),
                                  }),
                                  translate('quota.credential.sharedEdit', { name: selectedName })) : null,
                                hints.length > 1
                                  ? React.createElement('label', { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                                      translate('quota.credential.nameLabel'),
                                      React.createElement('select', {
                                        'data-testid': 'quota-cred-name-select',
                                        value: selectedName,
                                        onChange: (event) => { setCredDraft({ ...credDraft, name: event.target.value, shared: false }); setCredClearArmed(false) },
                                        style: quotaSelectStyle,
                                      },
                                      // 别名链说明：多个名字是同一密钥的备用存放槽（发现按序取第一个已配置的值），主名带「主名」标记。
                                      hints.map((hint, hintIndex) => React.createElement('option', { key: hint.name, value: hint.name }, `${hint.name}${hint.dedicated === true ? ` · ${translate('quota.credential.dedicated')}` : hintIndex === 0 ? ` · ${translate('quota.credential.primary')}` : ''} · ${hint.configured === true ? translate('quota.credential.configured') : translate('quota.credential.notConfigured')}`))))
                                  : React.createElement('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', alignSelf: 'center' } }, `${selectedName}${selectedHint?.dedicated === true ? ` · ${translate('quota.credential.dedicated')}` : ''}${selectedHint?.configured === true ? ` · ${translate('quota.credential.configured')}` : ''}`),
                                React.createElement('label', { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                                  translate('quota.credential.valueLabel'),
                                  React.createElement('input', {
                                    type: 'password',
                                    'data-testid': 'quota-cred-input-value',
                                    value: credDraft.value,
                                    onChange: (event) => setCredDraft({ ...credDraft, value: event.target.value }),
                                    autoComplete: 'off',
                                    style: inputStyle,
                                  })),
                                React.createElement('button', { type: 'button', 'data-testid': 'quota-cred-save', onClick: () => saveCredential(row.provider), disabled: credChangeBusy || credDraft.value.trim() === '', className: svcButtonClass(credDraft.value.trim() === '' ? 'brandGhost' : 'primary', 'sm') }, translate('quota.credential.save')),
                                ...(selectedHint?.configured === true && selectedHint?.writable !== false ? [React.createElement('button', { type: 'button', key: 'cred-clear', 'data-testid': 'quota-cred-clear', disabled: credChangeBusy, title: credClearArmed ? translate('quota.credential.clearConfirm') : undefined, onClick: () => { if (!credClearArmed) { setCredClearArmed(true); return } setCredClearArmed(false); void clearCredential(row.provider, selectedName) }, className: svcButtonClass(credClearArmed ? 'danger' : 'dangerGhost', 'sm'), style: { whiteSpace: 'nowrap' } }, translate(credClearArmed ? 'quota.credential.clearConfirm' : 'quota.credential.clear'))] : []),
                                React.createElement('button', { type: 'button', 'data-testid': 'quota-cred-cancel', onClick: closeCredEditor, className: svcButtonClass('row') }, translate('quota.resetCard.cancel')),
                              )
                            : React.createElement('div', { key: 'cred-entry', style: { display: 'flex' } },
                                React.createElement('button', {
                                  type: 'button',
                                  'data-testid': `quota-cred-edit-${row.provider}`,
                                  onClick: () => openCredEditor(row),
                                  className: svcButtonClass('brandGhost', 'sm'),
                                  style: { flex: '0 0 auto', whiteSpace: 'nowrap' },
                                // 宿主按 kind registry 下发凭据入口语义键；客户端只本地化，避免新增 kind 时复制分支。
                                // 已配置行统一显示「修改凭据（已配置）」——同一个编辑器，进去就能覆盖或清除。
                                }, translate(anyConfigured
                                  ? 'quota.credential.editExisting'
                                  : `quota.credential.${typeof row.credentialEntryKey === 'string' && row.credentialEntryKey !== '' ? row.credentialEntryKey : 'edit'}`)))]
                        })()
                      : []),
                    resetCardNodes,
                     // 卡片脚部（配置区）：类型下拉（当前选中 / 跟随自动识别）。
                    ...(isAdvanced ? [
                      React.createElement('div', { key: 'advanced-footer', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                      React.createElement('select', {
                        'data-testid': `quota-kind-select-${row.provider}`,
                        value: row.kind,
                        'aria-label': `${translate('quota.adapt')} · ${row.displayName || row.provider}`,
                        onChange: (event) => {
                           if (event.target.value === '__auto__') clearAdaptedKind(row.provider)
                          else adaptProvider(row.provider, event.target.value)
                        },
                        style: quotaSelectStyle,
                      },
                      QUOTA_KIND_OPTIONS.map((kind) => React.createElement('option', { key: kind, value: kind }, translate(`quota.kind.${kind}`))),
                       React.createElement('option', { value: '__auto__' }, translate('quota.followAuto')))),
                    // 油表分母（每日模型量）：只有宿主下发 realmCaps 的渠道才有这块。
                    // 平时是一个入口按钮，点开后给每个区域一个 M tokens 输入框 + 保存/恢复默认。
                    ...(isAdvanced && QUOTA_REALM_CAP_EDITOR_VISIBLE && row.realmCaps !== null && typeof row.realmCaps === 'object'
                      ? (() => {
                          const editing = realmCapDraft !== null && realmCapDraft.provider === row.provider
                          if (!editing) {
                            return [React.createElement('div', { key: 'realm-cap-entry', style: { display: 'flex' } },
                              React.createElement('button', {
                                type: 'button',
                                'data-testid': `quota-realm-cap-edit-${row.provider}`,
                                onClick: () => openRealmCapEditor(row),
                                className: svcButtonClass('ghost', 'sm'),
                                style: { flex: '0 0 auto', whiteSpace: 'nowrap' },
                              }, translate('quota.realmCap.edit')))]
                          }
                          const realms = Object.keys(row.realmCaps)
                          return [React.createElement('div', {
                            key: 'realm-cap-editor',
                            'data-testid': `quota-realm-cap-editor-${row.provider}`,
                            style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-card-bg)' },
                          },
                          ...realms.map((realm) => React.createElement('label', { key: `realm-${realm}`, style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                            `${realm} · ${translate('quota.realmCap.unit')}`,
                            React.createElement('input', {
                              type: 'number',
                              min: '0.01',
                              step: '1',
                              'data-testid': `quota-realm-cap-input-${row.provider}-${realm}`,
                              value: realmCapDraft.values[realm] ?? '',
                              onChange: (event) => setRealmCapDraft({ ...realmCapDraft, values: { ...realmCapDraft.values, [realm]: event.target.value } }),
                              style: inputStyle,
                            }))),
                          React.createElement('button', {
                            type: 'button',
                            'data-testid': `quota-realm-cap-save-${row.provider}`,
                            disabled: realmCapSaving,
                            onClick: saveRealmCaps,
                            className: svcButtonClass('primary', 'sm'),
                          }, translate('quota.realmCap.save')),
                          React.createElement('button', {
                            type: 'button',
                            'data-testid': `quota-realm-cap-reset-${row.provider}`,
                            onClick: () => resetRealmCaps(row.provider),
                            className: svcButtonClass('row'),
                          }, translate('quota.realmCap.reset')),
                          React.createElement('button', {
                            type: 'button',
                            'data-testid': `quota-realm-cap-cancel-${row.provider}`,
                            onClick: () => setRealmCapDraft(null),
                            className: svcButtonClass('row'),
                          }, translate('quota.resetCard.cancel')),
                          React.createElement('div', { style: { flexBasis: '100%', fontSize: '12px', lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.realmCap.hint')))]
                        })()
                      : []),
                     ] : []))
                 })),
          cardEditor !== null ? React.createElement(require('@deepseek-ai/dsh-client-ui-primitives').Modal, {
            open: true, title: translate('quota.resetCard.edit'), closeLabel: translate('quota.resetCard.cancel'), onClose: closeCardEditor,
          }, React.createElement('form', {
            'data-testid': 'quota-reset-dialog', 'aria-busy': resetCardSaving,
            onSubmit: (event) => { event.preventDefault(); void saveResetCard() },
            style: { display: 'grid', gap: '12px', minWidth: 0 },
          },
            React.createElement('p', { 'data-testid': 'quota-reset-channel', style: { margin: 0, overflowWrap: 'anywhere' } },
              translate('quota.resetCard.channel', { name: cardEditor.name })),
            cardEditor.codex && cardEditor.accounts.length > 0 ? resetField('accountLabel', React.createElement('select', {
              'data-testid': 'quota-reset-account-select', 'data-modal-autofocus': '', value: cardDraft.accountChoice,
              onChange: resetChange('accountChoice'), disabled: resetCardSaving, required: true, style: resetInputStyle,
            }, React.createElement('option', { value: '', disabled: true }, translate('quota.resetCard.pickAccount')),
            cardEditor.accounts.map((account) => React.createElement('option', { key: account, value: `account:${account}` }, account)),
            React.createElement('option', { value: 'manual' }, translate('quota.resetCard.manualAccount')))) : null,
            cardEditor.codex && (cardEditor.accounts.length === 0 || cardDraft.accountChoice === 'manual')
              ? resetInput('manualAccount', 'accountLabel', 'text', { required: true, 'data-modal-autofocus': cardEditor.accounts.length === 0 ? '' : undefined }) : null,
            resetAccount.length > 128 ? React.createElement('p', { role: 'alert', style: { ...hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)' } }, translate('quota.resetCard.accountTooLong')) : null,
            resetInput('date', 'dateLabel', 'date', { 'data-modal-autofocus': cardEditor.codex ? undefined : '' }),
            resetInput('time', 'timeLabel', 'time', { disabled: resetCardSaving || cardDraft.date === '' }),
            resetInput('label', 'nameLabel', 'text', { maxLength: 40, 'data-testid': 'quota-reset-input-name' }),
            resetCardError !== '' ? React.createElement('p', { role: 'alert', 'data-testid': 'quota-reset-error', style: { ...hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)', overflowWrap: 'anywhere' } }, resetCardError) : null,
            React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
              React.createElement('button', { type: 'button', 'data-testid': 'quota-reset-cancel', disabled: resetCardSaving, onClick: closeCardEditor, className: svcButtonClass('ghost', 'sm') }, translate('quota.resetCard.cancel')),
              React.createElement('button', { type: 'submit', 'data-testid': 'quota-reset-card-save', disabled: resetCardSaving || !resetAccountValid, className: svcButtonClass('primary', 'sm') }, translate(resetCardSaving ? 'quota.resetCard.saving' : 'quota.resetCard.add'))))) : null,
          quotaDeleteTarget !== null ? React.createElement(require('@deepseek-ai/dsh-client-ui-primitives').Modal, {
            open: true, title: translate('quota.card.deleteTitle', { name: quotaDeleteTarget.displayName || quotaDeleteTarget.provider }),
            closeLabel: translate('quota.resetCard.cancel'), onClose: () => { if (quotaCardPending === null) { setQuotaDeleteTarget(null); setQuotaCardError(null) } },
            footer: React.createElement(React.Fragment, null,
              React.createElement('button', { type: 'button', 'data-testid': 'quota-delete-cancel', 'data-modal-autofocus': '', disabled: quotaCardPending !== null, onClick: () => { setQuotaDeleteTarget(null); setQuotaCardError(null) }, className: svcButtonClass('ghost', 'sm') }, translate('quota.resetCard.cancel')),
              React.createElement('button', { type: 'button', 'data-testid': 'quota-delete-confirm', disabled: quotaCardPending !== null, onClick: () => updateQuotaCard(quotaDeleteTarget.provider, { kind: null }), className: svcButtonClass('danger', 'sm') }, translate('quota.card.delete'))),
          }, React.createElement('p', null, translate('quota.card.deleteBody')),
          quotaCardError?.provider === quotaDeleteTarget.provider ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, quotaCardError.text) : null) : null,
          ...(candidateRows.length > 0 ? [React.createElement('div', { key: 'quota-add-adapt', 'data-testid': 'quota-add-adapt', style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: adaptedRows.length > 0 ? '10px' : '4px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
            React.createElement('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.addAdapt')),
            React.createElement('select', { 'data-testid': 'quota-add-provider', value: addProvider, onChange: (event) => setAddProvider(event.target.value), style: quotaSelectStyle },
              React.createElement('option', { value: '' }, translate('quota.addPickProvider')),
              candidateRows.map((row) => React.createElement('option', { key: row.provider, value: row.provider }, row.displayName || row.provider))),
            React.createElement('select', { 'data-testid': 'quota-add-kind', value: addKind, onChange: (event) => setAddKind(event.target.value), style: quotaSelectStyle },
              React.createElement('option', { value: '' }, translate('quota.addPickKind')),
              QUOTA_KIND_OPTIONS.map((kind) => React.createElement('option', { key: kind, value: kind }, translate(`quota.kind.${kind}`)))),
            React.createElement('button', {
              type: 'button',
              'data-testid': 'quota-add-submit',
              disabled: addProvider === '' || addKind === '',
              onClick: () => {
                adaptProvider(addProvider, addKind)
                setAddProvider('')
                setAddKind('')
              },
              className: svcButtonClass(addProvider === '' || addKind === '' ? 'brandGhost' : 'primary', 'sm'),
            }, translate('quota.adapt')))] : [])))
      }

      function QuotaSection() {
        const translate = useTranslation()
        useQuotaPageRefresh('quota')
        return React.createElement('div', { 'data-dshsvc-root': '', className: 'dshsvc-page' },
          React.createElement(SvcPageHeader, { title: translate('quota.cardTitle') }),
          React.createElement('div', { style: SVC_TAB_PANEL_STYLE }, React.createElement(RemoteQuotaCard, null)))
      }

      return {
        QuotaRing,
        RemoteQuotaCard,
        OverviewQuotaSnapshot,
        QuotaSection,
        useQuotaPageRefresh,
        renderAgentQuota,
      }
    }
