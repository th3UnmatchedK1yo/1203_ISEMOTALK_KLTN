import { expect, it } from 'vitest'
import { liveSummary } from '../livePaint'

it('separates hard cuts, unseen cards, missing votes, dropped and unfinished clips', () => {
  const stats = liveSummary([
    {paintMs:800,cut:false,feedback:'useful'},
    {paintMs:1400,cut:false,feedback:'wrong'},
    {paintMs:3200,cut:true,feedback:'late'},
    {paintMs:null,cut:false,feedback:null},
  ],8,1,1)
  expect(stats).toMatchObject({timed:2,cut:1,unobserved:1,p50Ms:800,p95Ms:1400,dropRate:.1,lossRate:.2,rated:3,nuisanceAmongRated:2/3})
  expect(liveSummary([],0,0,0)).toMatchObject({p95Ms:null,dropRate:null,nuisanceAmongRated:null})
})
