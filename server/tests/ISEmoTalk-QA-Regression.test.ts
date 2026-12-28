/**
 * Đặt tệp trong server/tests/ của 1203_ISEMOTALK_KLTN.
 * npm test -- server/tests/ISEmoTalk-QA-Regression.test.ts
 *
 * Chỉ dùng dữ liệu giả và SQLite trong bộ nhớ. Không khởi chạy HTTP hay GPU.
 * Nhóm đầu giữ hành vi đúng. Nhóm sau kiểm tra tiêu chí sản phẩm đề xuất,
 * dự kiến còn thất bại trên bản FTISU ngày 15/12/2026. Chạy riêng trước khi đưa vào CI.
 * Giả định negativeRatio vẫn dùng cho cột "Tiêu cực KH" và attention dành cho
 * giám sát nghiệp vụ. Nếu tách trường hoặc tách hàng đợi, hãy trỏ kiểm thử vào
 * trường KH và hàng đợi nghiệp vụ mới.
 */
import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { openDb, type DB } from '../src/db'
import type { Speaker, Emotion, Decision } from '../src/domain'
import * as repo from '../src/repo'
import { buildAnalytics } from '../src/reports'
import { applyReview, HttpError } from '../src/review'

function turn(speaker: Speaker, emotion: Emotion, start: number,
              decision: Decision = 'AUTO_ACCEPT'): repo.NewUtterance {
  const label = { emotion, confidence: 0.85 }
  return { speaker, text: 'Câu thử', start, end: start + 1, decision,
    fused: label, acoustic: label, lexical: label, conflictAlert: false }
}

function seed(db: DB, id: string, turns: repo.NewUtterance[]) {
  repo.insertCall(db, { id, title: id, agentName: '', customerName: '',
    callDate: '2026-12-12', source: 'upload', agentChannel: 0, stageLog: [] })
  repo.replaceUtterances(db, id, turns)
  repo.updateCall(db, id, { status: 'ready', duration: Math.max(...turns.map(x => x.end)) })
  repo.refreshDerived(db, id)
  const result = repo.getCallDetail(db, id)
  assert.ok(result)
  return result
}

function withDb(run: (db: DB) => void) {
  const db = openDb(':memory:')
  try { run(db) } finally { db.close() }
}

describe('Đối chứng', () => {
  it('KH bình thường và NV tức giận cho tỷ lệ KH bằng 0', () => withDb(db => {
    const call = seed(db, 'C1', [turn('customer', 'neutral', 0), turn('agent', 'angry', 1)])
    assert.equal(call.negativeRatio, 0)
  }))
  it('KH bị ABSTAIN toàn bộ thì chưa có tỷ lệ KH từ mô hình', () => withDb(db => {
    const call = seed(db, 'C2', [turn('customer', 'neutral', 0, 'ABSTAIN'), turn('agent', 'neutral', 1)])
    assert.equal(call.negativeRatio, null)
  }))
  it('Ba mảnh ngắn không đủ bằng chứng cho chuỗi tiêu cực kéo dài', () => withDb(db => {
    const call = seed(db, 'C3', [0, 1, 2].map(t => turn('customer', 'angry', t)))
    assert.equal(call.moments.filter(m => m.type === 'sustained_negative').length, 0)
  }))
  it('Lưu nháp giữ lượt chưa chốt và ghi nhận OP cùng EMO', () => withDb(db => {
    const call = seed(db, 'C4', [turn('customer', 'neutral', 0, 'ABSTAIN')])
    const result = applyReview(db, call.id, { baseVersion: call.version, utterances: {}, moments: {},
      opStatus: 'compliant', emoStatus: 'confirmed_calm', complete: false })
    assert.equal(result.reviewStatus, 'in_progress')
    assert.equal(result.unreviewedAbstainCount, 1)
    assert.equal(result.opStatus, 'compliant')
    assert.equal(result.emoStatus, 'confirmed_calm')
  }))
  it('QA chốt nhãn cho ABSTAIN thì thống kê cuối ghi nhận kết luận của người', () => withDb(db => {
    const call = seed(db, 'C5', [turn('customer', 'neutral', 0, 'ABSTAIN')])
    const result = applyReview(db, call.id, { baseVersion: call.version, moments: {},
      utterances: { [call.utterances[0].id]: { decision: 'corrected', emotion: 'angry' } },
      opStatus: 'compliant', emoStatus: 'customer_frustrated', complete: true })
    assert.equal(result.reviewStatus, 'reviewed')
    const report = buildAnalytics(db, {})
    assert.equal(report.finalCustomerNegativeRatio, 1)
    assert.equal(report.modelCustomerEmotion.angry, 0)
    assert.equal(report.humanCustomerEmotion.angry, 1)
  }))
})

describe('Tiêu chí đề xuất cho QA vận hành', () => {
  it('Chưa gán vai thì cột KH phải hiển thị N/A', () => withDb(db => {
    const call = seed(db, 'R1', [turn('unknown', 'neutral', 0)])
    assert.equal(call.negativeRatio, null)
  }))
  it('Chỉ có NV tức giận thì không có tỷ lệ tiêu cực của KH', () => withDb(db => {
    const call = seed(db, 'R2', [turn('agent', 'angry', 0)])
    assert.equal(call.negativeRatio, null)
  }))
  it('Không suy ra cùng một người đổi cảm xúc từ hai lượt chưa gán vai', () => withDb(db => {
    const call = seed(db, 'R3', [turn('unknown', 'neutral', 0), turn('unknown', 'angry', 1)])
    assert.equal(call.escalationCount, 0)
  }))
  it('Không cộng 59 giây không có lời KH vào một chuỗi tiêu cực', () => withDb(db => {
    const call = seed(db, 'R4', [turn('customer', 'angry', 0), turn('agent', 'neutral', 1),
      turn('customer', 'angry', 60)])
    assert.equal(call.moments.some(m => m.type === 'sustained_negative'), false)
  }))
  it('Hoàn tất nghiệp vụ cần kết luận khi cả OP và EMO còn trống', () => withDb(db => {
    const call = seed(db, 'R5', [turn('customer', 'neutral', 0)])
    assert.throws(() => applyReview(db, call.id, { baseVersion: call.version,
      utterances: {}, moments: {}, complete: true }),
      (e: unknown) => e instanceof HttpError && [400, 409, 422].includes(e.status))
    assert.equal(repo.getCallDetail(db, call.id)?.reviewStatus, 'unreviewed')
  }))
  it('Tám ca chờ gán nhãn không đẩy ca KH tiêu cực liên tiếp khỏi danh sách nghiệp vụ', () => withDb(db => {
    for (let i = 0; i < 8; i++) seed(db, 'uncertain-' + i, [turn('unknown', 'neutral', 0, 'ABSTAIN')])
    const high = seed(db, 'customer-priority', Array.from({length:20}, (_,i)=>i).map(t => turn('customer', 'angry', t)))
    assert.equal(high.priority, 'high')
    const list = buildAnalytics(db, {}).attention.map(row => row.id)
    assert.ok(list.includes(high.id), 'Danh sách chỉ có ' + list.join(', '))
  }))
})
