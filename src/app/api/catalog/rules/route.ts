import { NextResponse } from 'next/server';

import { describeDedupRules } from '@/lib/catalog/dedup-rules';

/** 当前判重规则（权重/阈值），后台"视频目录"页展示用 */
export async function GET() {
  return NextResponse.json(describeDedupRules());
}
