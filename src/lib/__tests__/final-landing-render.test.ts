import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { LandingPage } from '@/pages/LandingPage'
describe('Public product landing', () => {
  it('describes real functions without leaking calls or inventing model outputs', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(LandingPage)))
    assert.match(html, /Phân tích cảm xúc cuộc gọi/)
    assert.match(html, /Chuyên viên QA/)
    assert.match(html, /Tình huống minh họa/)
    assert.match(html, /Không sử dụng dữ liệu cuộc gọi thật hoặc kết quả dự đoán/)
    assert.doesNotMatch(html, /(?:href|src)="https?:|<iframe|<audio/)
    assert.match(html, /href="\/login"/)
    assert.doesNotMatch(html, /DEMO-0001|CALL-0001|DataHive - Real Call/)
  })
})

it('explains the hypothetical extra cue without claiming to have run inference', () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(LandingPage)))
  assert.match(html, /Chỉ từ khóa/)
  assert.match(html, /Thêm cảm xúc/)
  assert.match(html, /00:24/)
  assert.match(html, /Giả định giọng khách thay đổi/)
  assert.doesNotMatch(html, /\/api\/study|\/api\/calls/)
})

it('keeps the four chapters and the same budget simulation available from a signed-in session', () => {
  const html = renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(LandingPage, { signedIn: true })),
  )
  for (const chapter of ['workflow', 'example', 'verdict', 'measure']) {
    assert.ok(html.includes('href="#' + chapter + '"'))
    assert.ok(html.includes('id="' + chapter + '"'))
  }
  assert.match(html, /href="\/calls"/)
  assert.doesNotMatch(html, /href="\/login"|\/api\//)
  assert.match(html, /Xem diễn biến/)
  assert.match(html, /Đang chờ xử lý/)
  assert.match(html, /00:31–00:35/)
  assert.match(html, /00:23–00:27/)
})
