import { useMemo, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Flag, Headphones, Play, Search, Link2, Download } from 'lucide-react'
import { beginInlineEdit, type StudioInlineEdit } from '@/lib/studioEvidence'
import {
  decisionRecord,
  STEPS,
  choices,
  outcomes,
  clipPlan,
  clock,
  collectCues,
  scoreParts,
  type Sheet,
  type Criterion,
} from '../../../shared/workflow'
import type { CallDetail, Speaker, UtteranceDto, UtteranceReviewPatch } from '@/types/api'
import './business.css'

type Props = {
  inline: StudioInlineEdit | null
  setInline: (v: StudioInlineEdit | null) => void
  call: CallDetail
  turns: UtteranceDto[]
  active: string[]
  selected: string | null
  tab: string
  changeTab: (t: string) => void
  onJump: (id: string) => void
  onSeek: (t: number, p: boolean, end?: number) => void
  changed: boolean
  locked: boolean
  dirty: boolean
  patch: (id: string, p: UtteranceReviewPatch) => void
  sheet: Sheet
  onEdit: (s: Sheet) => void
  verdict: ReactNode
  history: ReactNode
}
const roles = { agent: 'Nhân viên', customer: 'Khách hàng', unknown: 'Chưa gán vai' }
function exportSaved(c: CallDetail) {
  if (!c.sheet || c.reviewStatus !== 'reviewed') return
  const data = decisionRecord(c)
  if (!data) return
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'QA-' + c.id + '-v' + c.version + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function BusinessPanel({
  inline,
  setInline,
  call,
  turns,
  active,
  selected,
  tab,
  changeTab,
  onJump,
  onSeek,
  changed,
  locked,
  dirty,
  patch,
  sheet: s,
  onEdit,
  verdict,
  history,
}: Props) {
  const [query, search] = useState('')
  const [only, showCues] = useState(false)
  const editing = inline?.utteranceId,
    editingText = inline?.text ?? ''
  const cues = useMemo(() => collectCues(turns, changed ? [] : call.moments, true, !changed), [turns, changed, call.moments])
  const clips = useMemo(() => clipPlan(cues, call.duration), [cues, call.duration])
  const sourceText = useMemo(() => new Map(call.utterances.map((t) => [t.id, t.text])), [call.utterances])
  const byId = useMemo(() => new Map(cues.map((c) => [c.id, c])), [cues])
  const chosen = turns.find((u) => u.id === selected)
  const matches = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('vi')
    return turns.filter((t) => (!only || byId.has(t.id)) && (!q || t.text.toLocaleLowerCase('vi').includes(q)))
  }, [query, turns, only, byId])
  const clipDuration = clips.reduce((a, b) => a + b.end - b.start, 0)
  const hasAudio = !!(call.hasAudio && call.audioUrl)
  const hasCustomer = turns.some((t) => t.speaker === 'customer')
  const parts = call.riskScore == null ? null : scoreParts(
    call.negativeRatio,
    call.escalationCount,
    call.moments.some((m) => m.type === 'sustained_negative'),
  )
  const openTab = ['qa', 'audit'].includes(tab) ? tab : 'sheet'
  const completed = s.items.filter((a) => a.result).length
  const edit = (fields: Partial<Sheet>) => onEdit({ ...s, ...fields })
  const item = (i: number, p: Partial<Criterion>) =>
    edit({ items: s.items.map((v, j) => (i === j ? { ...v, ...p } : v)) })
  function jump(id: string, play = true) {
    const u = turns.find((t) => t.id === id)
    if (!u) return
    search('')
    showCues(false)
    onJump(id)
    if (play && hasAudio) onSeek(u.start, true, u.end)
  }
  function cite(value: string, onChange: (v: string) => void, label: string) {
    const linked = turns.find((t) => t.id === value)
    return (
      <div className="case-cite">
        {linked && (
          <button type="button" className="case-stamp" onClick={() => jump(value)}>
            <Link2 size={13} /> {clock(linked.start)} · {roles[linked.speaker]}
          </button>
        )}
        <button
          type="button"
          disabled={locked || !chosen || chosen.id === value}
          aria-label={'Dẫn chứng ' + label}
          onClick={() => chosen && onChange(chosen.id)}
        >
          {linked ? 'Đổi sang' : 'Dẫn lượt'} {chosen ? clock(chosen.start) : 'đang chọn'}
        </button>
        {linked && (
          <button type="button" disabled={locked} onClick={() => onChange('')}>
            Bỏ liên kết
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="case-grid">
      <section aria-label="Đối chiếu cuộc gọi" className="case-left">
        <div className="case-strip">
          <h2>
            <Headphones size={18} /> Nghe đối chiếu <span>{cues.length} gợi ý</span>
          </h2>
          <details className="case-note">
            <summary>
              {changed
                ? 'Đang sửa dữ liệu · lưu để tính lại'
                : !hasCustomer
                  ? 'Chưa xác định khách hàng'
                  : !parts
                    ? 'Chưa đủ tín hiệu cảm xúc khách hàng'
                    : 'Ưu tiên nghe ' + call.riskScore + '/85 · xem căn cứ'}
            </summary>
            {!changed && call.customerCoverage != null && (
              <p>Độ phủ nhãn trên lời khách {Math.floor(call.customerCoverage * 100)}%. Ngưỡng thử nghiệm để xếp điểm là 50%. Chuỗi tiêu cực cần đủ 20 giây nói.</p>
            )}
            {!changed && parts && (
              <p>
                {parts[0]}/40 theo tỷ lệ thời lượng tiêu cực · {parts[1]}/20 chuyển xấu · {parts[2]}/25 kéo dài.
                Tính trên {call.negativeDurations?.modelCustomer.seconds.toFixed(1) ?? '—'} giây có nhãn mô hình
                dùng được của khách. Đây là quy tắc xếp hàng nghe.
              </p>
            )}
            <p>
              Kiểm tra vai người nói trước khi nhận xét. Lượt chưa rõ vai chỉ được gợi ý theo từ khóa hoặc cờ QA. Có thể bỏ sót câu, hiểu sai phủ định hoặc nhận sai lời nói.
            </p>
          </details>
          {clips.length > 0 && (
            <>
              <div className="case-reel">
                {clips.map((c, i) => (
                  <button
                    aria-label={
                      'Đoạn ' + clock(c.start) + ' · ' + c.ids.map((id) => byId.get(id)?.reason).join(', ')
                    }
                    key={i}
                    onClick={() => {
                      jump(c.ids[0], false)
                      if (hasAudio) onSeek(c.start, true, c.end)
                    }}
                    title={c.ids.map((id) => byId.get(id)?.reason).join(' · ')}
                  >
                    {hasAudio && <Play size={12} />}
                    {clock(c.start)} – {clock(c.end)}
                  </button>
                ))}
              </div>
              <small>
                {clipDuration.toFixed(1)} giây sau khi gộp các đoạn trùng, kèm 1 giây mỗi bên.{' '}
                {hasAudio ? 'Hãy nghe thêm ngữ cảnh khi cần.' : 'Cuộc gọi chỉ có văn bản.'}
              </small>
            </>
          )}
          {!cues.length && <small>Chưa có đoạn gợi ý. Vẫn cần kiểm tra diễn biến và kết quả cuộc gọi.</small>}
        </div>
        <div className="case-search">
          <Search size={16} />
          <input
            disabled={!!inline}
            aria-label="Tìm lời thoại"
            placeholder="Tìm lời thoại…"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <button disabled={!!inline} aria-pressed={only} onClick={() => showCues(!only)}>
            {only ? 'Hiện tất cả' : 'Chỉ gợi ý'}
          </button>
        </div>
        {inline && (
          <p className="case-warn">
            Đang sửa lời. <button onClick={() => jump(inline.utteranceId, false)}>Về đoạn đang sửa</button>
          </p>
        )}
        <div className="case-turns" role="region" aria-label="Lời thoại" tabIndex={0}>
          {matches.map((u) => (
            <article
              key={u.id}
              data-utterance-id={u.id}
              data-active={active.includes(u.id)}
              data-picked={selected === u.id}
            >
              <header>
                <button
                  className="case-stamp"
                  aria-label={(hasAudio ? 'Nghe ' : 'Chọn ') + clock(u.start)}
                  onClick={() => {
                    onJump(u.id)
                    if (hasAudio) onSeek(u.start, true, u.end)
                  }}
                >
                  {hasAudio && <Play size={12} />}
                  {clock(u.start)}
                </button>
                <select
                  aria-label={'Vai ' + u.id}
                  value={u.speaker}
                  disabled={locked}
                  data-role={u.speaker}
                  onChange={(e) => patch(u.id, { speaker: e.target.value as Speaker })}
                >
                  {Object.entries(roles).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-pressed={u.flagged}
                  aria-label={'Gắn cờ ' + u.id}
                  disabled={locked}
                  title="Gắn cờ làm căn cứ"
                  onClick={() => patch(u.id, { flagged: !u.flagged })}
                >
                  <Flag size={14} fill={u.flagged ? 'currentColor' : 'none'} />
                </button>
              </header>
              <button className="case-line" aria-pressed={selected === u.id} onClick={() => onJump(u.id)}>
                {u.text || 'Chưa có lời thoại'}
              </button>
              <div className="case-basis">
                {u.speaker === 'unknown' && u.roleHint && !locked &&
                  sourceText.get(u.id) === u.text && (
                    <button className="role-hint" type="button"
                      title="Gợi ý từ lời thoại, học trên kịch bản OneVoice. Nghe trước khi xác nhận."
                      onClick={() => patch(u.id, { speaker: u.roleHint })}>
                      Nghe lại và xác nhận vai dự đoán · {roles[u.roleHint]}
                    </button>
                  )}
                {byId.has(u.id) && <span>{byId.get(u.id)?.reason}</span>}
                {selected === u.id && <small>Đang chọn</small>}
                {selected === u.id && editing !== u.id && (
                  <button
                    disabled={locked || !!inline}
                    onClick={() => {
                      search('')
                      showCues(false)
                      setInline(beginInlineEdit(u))
                    }}
                  >
                    Sửa lời
                  </button>
                )}
              </div>
              {editing === u.id && (
                <div>
                  <textarea
                    disabled={locked}
                    aria-label="Chỉnh lời"
                    value={editingText}
                    maxLength={4000}
                    onChange={(e) => inline && setInline({ ...inline, text: e.target.value })}
                  />
                  <button
                    disabled={locked || (!editingText.trim() && !!u.text && !hasAudio)}
                    onClick={() => {
                      patch(u.id, { text: editingText.trim() })
                      setInline(null)
                    }}
                  >
                    Áp dụng
                  </button>{' '}
                  <button onClick={() => setInline(null)}>Hủy</button>
                </div>
              )}
            </article>
          ))}
          {!matches.length && <p className="p-4">Không có lượt phù hợp.</p>}
        </div>
      </section>
      <section className="case-right" aria-label="Hồ sơ thẩm định">
        <nav>
          {[
            ['sheet', 'Phiếu QA'],
            ['qa', 'Kết luận'],
            ['audit', 'Lịch sử'],
          ].map(([k, v]) => (
            <button key={k} aria-pressed={openTab === k} onClick={() => changeTab(k)}>
              {v}
            </button>
          ))}
        </nav>
        <div key={openTab} className="case-scroll">
          {openTab === 'audit' ? (
            history
          ) : openTab === 'qa' ? (
            verdict
          ) : (
            <div className="case-form">
              <h2>
                Vấn đề và hướng xử lý <span>QA · v1</span>
              </h2>
              {call.reviewStatus === 'reviewed' && !call.sheet && (
                <p className="case-warn">
                  Bản đã chốt trước đây chưa có phiếu. Có thể bổ sung khi tái thẩm định.
                </p>
              )}
              {s.needsReview && (
                <p className="case-warn">
                  Căn cứ đã thay đổi. Đọc lại các liên kết và đối chiếu kết luận.{' '}
                  <button disabled={locked || changed} onClick={() => edit({ needsReview: false })}>
                    Tôi đã kiểm tra lại
                  </button>
                </p>
              )}
              {!turns.length && (
                <p className="case-warn">
                  Không có lượt thoại để dẫn chứng. Hãy kiểm tra lại tệp và bước tách lời trước khi thẩm định.
                </p>
              )}
              {!changed && !hasCustomer && (
                <p className="case-warn">
                  Chưa xác định được vai khách. Nếu không thể phân biệt hai người, chọn “Chưa đủ căn cứ” và ghi rõ
                  giới hạn.
                </p>
              )}
              {changed && (
                <p className="case-warn">
                  Lưu bản nháp sau khi sửa lời hoặc gán vai. Nhận định phụ thuộc dữ liệu cũ cần được kiểm tra lại.
                </p>
              )}
              <label>
                Khách cần hỗ trợ gì?
                <textarea
                  maxLength={1000}
                  rows={2}
                  disabled={locked}
                  value={s.issue}
                  placeholder="Ghi yêu cầu nghe được…"
                  onChange={(e) => edit({ issue: e.target.value })}
                />
              </label>
              <label>
                Nhân viên đã xử lý thế nào?
                <textarea
                  maxLength={1000}
                  rows={2}
                  disabled={locked}
                  value={s.response}
                  placeholder="Ghi thao tác hoặc cam kết cụ thể…"
                  onChange={(e) => edit({ response: e.target.value })}
                />
              </label>
              <label>
                Kết quả tại thời điểm kết thúc
                <select
                  disabled={locked}
                  value={s.outcome}
                  onChange={(e) => edit({ outcome: e.target.value as Sheet['outcome'] })}
                >
                  <option value="">Chọn tình trạng…</option>
                  {Object.entries(outcomes).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {cite(s.evidence, (evidence) => edit({ evidence }), 'kết quả')}
              <small>Chọn câu bên lời thoại rồi bấm “Dẫn lượt”. Bấm mốc đã liên kết để xem lại đoạn gốc.</small>
              <h2>
                Tiêu chí thẩm định <span>{completed}/4</span>
              </h2>
              <small>Khung mẫu cho cuộc gọi hỗ trợ. Mỗi mục chưa đạt cần có đoạn dẫn và lý do.</small>
              {s.items.map((a, i) => (
                <fieldset key={a.key}>
                  <legend>
                    {i + 1}. {STEPS[i][1]}
                  </legend>
                  <div>
                    {Object.entries(choices).map(([k, v]) => (
                      <button
                        disabled={locked}
                        key={k}
                        data-choice={k}
                        aria-pressed={a.result === k}
                        onClick={() => item(i, { result: a.result === k ? '' : (k as Criterion['result']) })}
                      >
                        {a.result === k && <Check size={12} />}
                        {v}
                      </button>
                    ))}
                  </div>
                  {(a.result === 'miss' || a.note || a.evidence) && (
                    <>
                      {cite(a.evidence, (evidence) => item(i, { evidence }), a.key)}
                      <input
                        aria-label={'Lý do ' + a.key}
                        maxLength={500}
                        disabled={locked}
                        value={a.note}
                        placeholder="Điều đã nghe và bước còn thiếu"
                        onChange={(e) => item(i, { note: e.target.value })}
                      />
                    </>
                  )}
                </fieldset>
              ))}
              <label>
                Điều chưa thể xác minh
                <input
                  disabled={locked}
                  maxLength={1000}
                  value={s.limit}
                  onChange={(e) => edit({ limit: e.target.value })}
                  placeholder="Ví dụ, hai người nói chồng tiếng"
                />
              </label>
              <label>
                Gợi ý cho lần gọi sau
                <textarea
                  disabled={locked}
                  maxLength={1000}
                  value={s.coaching}
                  onChange={(e) => edit({ coaching: e.target.value })}
                  rows={2}
                  placeholder="Một việc cụ thể nhân viên có thể làm…"
                />
              </label>
              <div className="case-foot">
                {call.sheet && call.reviewStatus === 'reviewed' && (
                  <button
                    disabled={dirty}
                    onClick={() => exportSaved(call)}
                    title="Chỉ mã, phiên bản, mốc thời gian và kết luận đã lưu"
                  >
                    <Download size={14} /> JSON rút gọn
                  </button>
                )}
                <button className="case-next" onClick={() => changeTab('qa')}>
                  Sang kết luận <ArrowRight size={15} />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
