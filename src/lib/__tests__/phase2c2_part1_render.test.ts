// Native React server rendering smoke tests. No extra test dependencies or DOM shim.
import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { EvidenceInspector } from '@/components/studio/EvidenceInspector'
import { StudioTranscriptList } from '@/components/studio/StudioTranscriptList'
import { beginInlineEdit } from '@/lib/studioEvidence'
import type { UtteranceDto } from '@/types/api'

function utterance(overrides: Partial<UtteranceDto> = {}): UtteranceDto {
  return {
    id: 'u1', idx: 0, speaker: 'customer', originalSpeaker: 'customer', text: 'Nội dung', originalText: 'Nội dung', start: 0, end: 3,
    acoustic: null, lexical: null, fused: { emotion: 'neutral', confidence: 0.9 }, agreement: null,
    gateBeta: null, jsdCrossModal: null, jsdBasis: null, asrConf: null, reliabilityScore: null, conformalSet: null,
    decision: null, abstainReason: null, conflictAlert: null, metadataStatus: null,
    review: { decision: null, emotion: null, note: '' }, flagged: false, textEdited: false, speakerEdited: false,
    ...overrides,
  }
}

function renderEvidence(u: UtteranceDto, snapshot: UtteranceDto = u, note = ''): string {
  return renderToStaticMarkup(createElement(EvidenceInspector, {
    utterance: u, snapshotUtterance: snapshot, provenance: 'imported', noteInput: note, hasAudio: false,
    onPatchUtterance: () => {}, onSeekUtterance: () => {},
  }))
}

describe('2C-2 Part 1 — native React static rendering', () => {
  it('renders a legacy top-1 only, escapes user text and preserves raw note whitespace', () => {
    const u = utterance({text:'<script>test</script>'})
    const html = renderEvidence(u, u, 'Cần xem ')
    assert.match(html,/Không có phân bố xác suất 4 lớp/)
    assert.doesNotMatch(html,/height:90%/)
    assert.match(html,/&lt;script&gt;test&lt;\/script&gt;/)
    assert.doesNotMatch(html,/<script>/)
    assert.match(html,/Cần xem <\/textarea>/)
    assert.match(html,/Tới mốc thời gian/)
    assert.doesNotMatch(html,/Nghe lượt này/)
  })
  it('renders the real 0.1% probability without an artificial minimum bar height', () => {
    const u=utterance({fused:{emotion:'neutral',confidence:.999,probs:{neutral:.999,happy:.001,sad:0,angry:0}}})
    const html=renderEvidence(u)
    assert.match(html,/height:0\.1%/)
    assert.match(html,/height:0%/)
    assert.doesNotMatch(html,/height:6%/)
  })
  it('retains resolved ABSTAIN and model evidence separately from the human conclusion', () => {
    const u=utterance({ decision:'ABSTAIN',conformalSet:[], review:{decision:'corrected',emotion:'sad',note:''}, metadataStatus:'mock' })
    const html=renderEvidence(u)
    assert.match(html,/Tập rỗng/)
    assert.match(html,/Quyết định ABSTAIN gốc được giữ nguyên/)
    assert.match(html,/Kết luận QA/)
    assert.match(html,/Bằng chứng mô phỏng/)
    assert.doesNotMatch(html,/Xác nhận nhãn mô hình/)
  })
  it('warns about a changed draft even if original text is null and refuses invalid charts', () => {
    const original=utterance({originalText:null})
    const u={...original,text:'Đã sửa',fused:{emotion:'neutral' as const,confidence:.8,probs:{neutral:.8,happy:.5,sad:0,angry:0}}}
    const html=renderEvidence(u,original)
    assert.match(html,/Mô hình không chạy lại trên văn bản đã sửa/)
    assert.match(html,/Phân bố xác suất không hợp lệ/)
    assert.doesNotMatch(html,/height:80%/)
    assert.doesNotMatch(html,/Xác nhận nhãn mô hình/)
  })
  it('renders at most one bounded page and one pinned editor even on thousands of turns', () => {
    const rows=Array.from({length:5000},(_,i)=>utterance({id:`u${i}`,idx:i,speaker:i===4999?'agent':'customer'}))
    const edit={...beginInlineEdit(rows[4999]),text:'Nội dung chưa áp dụng'}
    const html=renderToStaticMarkup(createElement(StudioTranscriptList,{
      utterances:rows,originalUtterances:rows,hasAudio:false,selectedUtteranceId:'u4999',activeUtteranceIds:['u1'],
      filter:'customer',inlineEdit:edit,onInlineEditChange:()=>{},onFilterChange:()=>{},onSelectUtterance:()=>{},onSeekUtterance:()=>{},onPatchUtterance:()=>{},
    }))
    assert.equal((html.match(/data-utterance-id=/g)??[]).length,51)
    assert.match(html,/Lượt đang sửa được ghim/)
    assert.match(html,/Nội dung chưa áp dụng/)
    assert.match(html,/Lượt đang chọn nằm ngoài bộ lọc/)
    assert.match(html,/Tới mốc lượt/)
  })
})

it('offers bounded playback as well as continuing into context only for calls with audio', () => {
  const u=utterance()
  const html=renderToStaticMarkup(createElement(EvidenceInspector, {
    utterance:u,snapshotUtterance:u,provenance:'imported',noteInput:'',hasAudio:true,
    onPatchUtterance:()=>{},onSeekUtterance:()=>{},
  }))
  assert.match(html,/Nghe đoạn/)
  assert.match(html,/Nghe tiếp/)
  assert.doesNotMatch(renderEvidence(u),/Nghe đoạn|Nghe tiếp/)
})
