// Chatwork 通知（成功・失敗・ファクトチェック）
import { getFirstScheduleKeyword, trimForLog, type Schedule, type WordPressConfig } from './_shared.ts';
import { formatScheduleFailureReason } from './_execution-state.ts';

// 送れなかったルームの理由を返す（全部送れたら空）
export async function sendChatworkNotifications(
  apiToken: string,
  roomIdsStr: string,
  template: string,
  title: string,
  url: string,
  keyword: string,
  status: string
): Promise<string[]> {
  const roomIds = Array.from(new Set(String(roomIdsStr || '')
    .split(/[\s,]+/)
    .map((value) => {
      const room = value.trim();
      const match = room.match(/(?:rid|rooms\/)(\d+)/i);
      return match?.[1] || (/^\d+$/.test(room) ? room : '');
    })
    .filter(Boolean)));

  if (roomIds.length === 0) return ['通知先ルームIDが正しくありません'];

  // 驛｢譎｢・ｽ・｡驛｢譏ｴ繝ｻ邵ｺ譎会ｽｹ譎｢・ｽ・ｼ驛｢・ｧ繝ｻ・ｸ驍ｵ・ｺ繝ｻ・ｮ髫ｶ蝣､霍昴・・ｯ郢晢ｽｻ
  let body = template;
  if (!body) {
    body = `予約投稿が完了しました。

タイトル:
{title}

キーワード:
{keyword}

投稿URL:
{url}

投稿状態:
{status}`;
  }

  // 髯樊ｺｽ蛻､霎溷､績繝ｻ・ｮ髫ｰ・ｰ郢晢ｽｻ
  body = body
    .replace(/{title}/g, title)
    .replace(/{url}/g, url)
    .replace(/{status}/g, status);

  const keywordValue = String(keyword || '').trim();
  const normalizedLines = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const filteredLines: string[] = [];

  for (const rawLine of normalizedLines) {
    const line = String(rawLine || '');

    if (!keywordValue && line.includes('{keyword}')) {
      continue;
    }

    const replaced = line.replace(/{keyword}/g, keywordValue);
    if (!keywordValue) {
      const trimmed = replaced.trim();
      if (/^(?:■\s*)?(?:キーワード|Keyword)[:：]?\s*$/i.test(trimmed)) {
        continue;
      }
    }

    filteredLines.push(replaced);
  }

  body = filteredLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  const errors: string[] = [];

  for (const roomId of roomIds) {
    try {
      const response = await fetch(`https://api.chatwork.com/v2/rooms/${roomId}/messages`, {
        method: 'POST',
        headers: {
          'X-ChatWorkToken': apiToken,
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body: `body=${encodeURIComponent(body)}`
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Status ${response.status}: ${text}`);
      }
      console.log(`Chatwork message sent to room ${roomId}`);
    } catch (error) {
      console.error(`Failed to send to Chatwork room ${roomId}:`, error);
      errors.push(`ルーム ${roomId} へ送れませんでした: ${trimForLog(error instanceof Error ? error.message : String(error), 200)}`);
    }
  }
  return errors;
}


export async function notifyScheduleExecutionFailure(
  schedule: Schedule,
  wpConfig: WordPressConfig,
  chatworkApiToken: string | null,
  error: unknown
): Promise<void> {
  const roomIds = String(schedule.chatwork_failure_room_id || '').trim();
  if (!chatworkApiToken || !roomIds) return;

  const reason = formatScheduleFailureReason(error);
  const keyword = getFirstScheduleKeyword(schedule);
  const template = `[info][title]予約投稿の実行に失敗しました[/title]
スケジュールID: ${schedule.id}
サイト: ${wpConfig.name}
URL: ${wpConfig.url}
キーワード: {keyword}
状態: 失敗

理由:
${reason}

記事生成または品質チェックの段階で停止しました。WordPressへの投稿前に止まっているため、AI生成内容、見出し構成、文字数制限、または品質チェック条件を確認してください。[/info]`;

  try {
    await sendChatworkNotifications(
      chatworkApiToken,
      roomIds,
      template,
      '予約投稿の実行に失敗しました',
      wpConfig.url,
      keyword,
      '失敗'
    );
  } catch (notifyError) {
    console.error('Schedule failure notification failed:', notifyError);
  }
}


export async function notifyScheduleAutoPaused(
  schedule: Schedule,
  wpConfig: WordPressConfig,
  chatworkApiToken: string | null,
  reason: string
): Promise<void> {
  const roomIds = String(schedule.chatwork_failure_room_id || '').trim();
  if (!chatworkApiToken || !roomIds) return;
  const template = `[info][title]予約投稿を自動停止しました[/title]
サイト: ${wpConfig.name}
URL: ${wpConfig.url}
理由: ${reason}
新しいタイトル（またはキーワード）を追加してから、予約投稿画面でスケジュールを再開してください。[/info]`;
  try {
    await sendChatworkNotifications(
      chatworkApiToken,
      roomIds,
      template,
      '予約投稿を自動停止しました',
      wpConfig.url,
      '',
      '停止'
    );
  } catch (notifyError) {
    console.error('Schedule auto-pause notification failed:', notifyError);
  }
}

// 詳細レポート（社内向け）の通知モード。「通知しない」はスケジュール個別の設定より優先する
export function resolveReportNotifyMode(
  accountMode: string | null | undefined,
  schedule: any | null,
): 'off' | 'anomaly' | 'every' {
  if (accountMode === 'off') return 'off';
  const every = typeof schedule?.fact_check_notify_on_every_run === 'boolean'
    ? schedule.fact_check_notify_on_every_run
    : accountMode === 'every';
  if (every) return 'every';
  const anomaly = typeof schedule?.fact_check_notify_on_anomaly === 'boolean'
    ? schedule.fact_check_notify_on_anomaly
    : accountMode !== 'every';
  return anomaly ? 'anomaly' : 'off';
}

// 詳細レポートと失敗通知の送り先。担当者用のレビュー通知先（schedule.chatwork_room_id）は使わない
export function resolveInternalRooms(
  settings: Map<string, string>,
  schedule: any | null,
): { reportRooms: string; failureRooms: string } {
  const failureRooms = String(settings.get('chatwork_room_id') || '').trim();
  return {
    reportRooms: String(
      schedule?.fact_check_alert_chatwork_room_id
      || settings.get('fact_check_alert_chatwork_room_id')
      || failureRooms,
    ).trim(),
    failureRooms,
  };
}

// 担当者へのレビュー依頼（確認用リンク）。届かなかった理由を返す（問題なければ空）
export async function sendScheduledReviewRequest(params: {
  schedule: Schedule;
  supabase: any;
  articleId: string;
  title: string;
  keyword: string;
  apiToken: string | null;
}): Promise<string[]> {
  const { schedule, supabase, articleId, title, keyword, apiToken } = params;
  const roomIds = String(schedule.chatwork_room_id || '').trim();
  if (!schedule.chatwork_notify_on_review || !roomIds) return [];
  if (!apiToken) return ['レビュー通知: ChatWork API Token が設定されていません'];

  const appUrl = Deno.env.get('APP_URL') || Deno.env.get('PUBLIC_APP_URL');
  if (!appUrl) {
    console.warn('ChatWork review notification skipped: APP_URL is not configured.');
    return ['レビュー通知: APP_URL が設定されていないため、確認用リンクを作れません'];
  }

  try {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32))).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const tokenHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))).map((byte) => byte.toString(16).padStart(2, '0')).join('');
    // Zero or an omitted value means the review link has no expiry.
    const requestedDays = Number(schedule.chatwork_review_expires_days ?? 0);
    const expiresDays = Number.isFinite(requestedDays) ? Math.min(365, Math.max(0, Math.trunc(requestedDays))) : 0;
    const { error } = await supabase.from('article_review_links').insert({
      article_id: articleId,
      token_hash: tokenHash,
      permission: ['view', 'comment', 'edit'].includes(String(schedule.chatwork_review_permission)) ? schedule.chatwork_review_permission : 'edit',
      expires_at: expiresDays === 0 ? null : new Date(Date.now() + expiresDays * 24 * 60 * 60 * 1000).toISOString(),
    });
    if (error) throw error;

    const recipients = Array.isArray(schedule.chatwork_recipients) ? schedule.chatwork_recipients : [];
    const toLines = recipients
      .filter((recipient: any) => String(recipient?.accountId || '').trim())
      .map((recipient: any) => { const name = String(recipient.name || '担当者').trim(); return `[To:${String(recipient.accountId).trim()}]${name.endsWith('さん') ? name : `${name}さん`}`; })
      .join('\n');
    const reviewUrl = `${appUrl.replace(/\/$/, '')}/review/${token}`;
    // 通知には、スケジュールで指定した入力だけを載せる。
    // タイトルセットだけで生成する場合、内部的にはタイトルを keyword としても
    // 扱うため、その値を「キーワード」として通知しないようにする。
    const hasConfiguredTitle = Boolean(schedule.title_set_id);
    const hasConfiguredKeyword = String(schedule.keyword || '')
      .split(',')
      .some((item) => item.trim());
    const configuredInputLines = [
      hasConfiguredTitle ? 'タイトル: {title}' : '',
      hasConfiguredKeyword ? 'キーワード: {keyword}' : '',
    ].filter(Boolean).join('\n');
    const defaultTemplate = `{recipients}

いつもお世話になっております。

以下の記事を作成しましたので、ご確認をお願いいたします。

■ タイトル
{title}

■ 確認用リンク
{url}

リンク有効期限: {expires_days}

恐れ入りますが、本通知から7日以内にご確認・ご返信をお願いいたします。
期日までにご返信がない場合は、内容をご承認いただいたものとして公開いたします。

公開後も、気になる箇所や修正のご希望がございましたら対応可能です。
お手数をおかけしますが、よろしくお願いいたします。`;
    const template = String(schedule.chatwork_message_template || defaultTemplate)
      .replace(/{recipients}/g, toLines)
      .replace(/{input}/g, configuredInputLines)
      .replace(/{expires_days}日/g, expiresDays === 0 ? '期限なし' : `${expiresDays}日`)
      .replace(/{expires_days}/g, expiresDays === 0 ? '期限なし' : `${expiresDays}日`);
    const errors = await sendChatworkNotifications(apiToken, roomIds, template, title, reviewUrl, keyword, 'レビュー依頼');
    return errors.map((message) => `レビュー通知: ${message}`);
  } catch (error) {
    console.error('ChatWork review notification failed:', error);
    return [`レビュー通知: ${error instanceof Error ? error.message : String((error as any)?.message || error)}`];
  }
}
