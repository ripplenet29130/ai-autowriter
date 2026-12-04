import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Check, ExternalLink } from 'lucide-react';
import { supabase } from '../services/supabaseClient';
import { apiKeyManager } from '../services/apiKeyManager';
import { getCurrentUserId, getOwnershipInsertFields } from '../services/accountScope';
import { useAuthStore } from '../store/useAuthStore';

type ReportNotifyMode = 'off' | 'anomaly' | 'every';

const REPORT_NOTIFY_MODES: Array<{ value: ReportNotifyMode; label: string }> = [
  { value: 'off', label: '通知しない' },
  { value: 'anomaly', label: '異常時だけ通知する' },
  { value: 'every', label: '毎回通知する' },
];

const normalizeChatworkRoomIds = (value: string): string[] => Array.from(new Set(
  String(value || '')
    .split(/[\s,]+/)
    .map((item) => {
      const trimmed = item.trim();
      const urlMatch = trimmed.match(/(?:rid|rooms\/)(\d+)/i);
      return urlMatch?.[1] || (/^\d+$/.test(trimmed) ? trimmed : '');
    })
    .filter(Boolean)
));

type ApiKeySettingsState = {
  serpApiKey: string;
  chatworkApiToken: string;
  chatworkRoomId: string;
  chatworkRoomName: string;
  reportRoomId: string;
  reportNotifyMode: ReportNotifyMode;
};

const useApiKeySettings = () => {
  const [settings, setSettings] = useState<ApiKeySettingsState>({
    serpApiKey: '',
    chatworkApiToken: '',
    chatworkRoomId: '',
    chatworkRoomName: '',
    reportRoomId: '',
    reportNotifyMode: 'anomaly',
  });
  // 読み込めないうちに保存すると、保存済みの値を初期値で上書きしてしまう
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const existingSerpKey = apiKeyManager.getApiKey('serpapi');
    if (existingSerpKey) {
      setSettings((prev) => ({ ...prev, serpApiKey: existingSerpKey }));
    }

    const loadAccountSettings = async () => {
      if (!supabase) return;
      const userId = getCurrentUserId();
      if (!userId) return;

      const { data, error } = await supabase
        .from('app_settings')
        .select('key,value')
        .eq('user_id', userId)
        .in('key', [
          'serpapi_key',
          'chatwork_api_token',
          'chatwork_room_id',
          'chatwork_room_name',
          'fact_check_alert_chatwork_room_id',
          'fact_check_notify_mode',
        ]);

      if (error) {
        console.error('Failed to load notification settings:', error);
        toast.error('設定を読み込めませんでした。画面を開き直してください');
        return;
      }

      const map = new Map<string, string>();
      (data || []).forEach((setting) => {
        map.set(String(setting.key), String(setting.value ?? ''));
      });

      setSettings((prev) => ({
        serpApiKey: map.get('serpapi_key') || prev.serpApiKey,
        chatworkApiToken: map.get('chatwork_api_token') || prev.chatworkApiToken,
        chatworkRoomId: map.get('chatwork_room_id') || prev.chatworkRoomId,
        chatworkRoomName: map.get('chatwork_room_name') || prev.chatworkRoomName,
        reportRoomId: map.get('fact_check_alert_chatwork_room_id') || prev.reportRoomId,
        reportNotifyMode: REPORT_NOTIFY_MODES.find((mode) => mode.value === map.get('fact_check_notify_mode'))?.value
          || prev.reportNotifyMode,
      }));
      setLoaded(true);

      const accountSerpKey = map.get('serpapi_key');
      if (accountSerpKey) {
        apiKeyManager.setApiKey('serpapi', accountSerpKey);
      }
    };

    void loadAccountSettings();
  }, []);

  const updateSettings = (patch: Partial<ApiKeySettingsState>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const saveSettings = async (values: Partial<ApiKeySettingsState>) => {
    if (!supabase) {
      toast.error('データベースに接続できません');
      return;
    }

    const ownership = getOwnershipInsertFields();
    const settingsToSave = [
      values.serpApiKey !== undefined
        ? {
            key: 'serpapi_key',
            value: values.serpApiKey.trim(),
            description: 'SerpAPI key for keyword search',
          }
        : null,
      values.chatworkApiToken !== undefined
        ? {
            key: 'chatwork_api_token',
            value: values.chatworkApiToken.trim(),
            description: 'ChatWork API token for notifications',
          }
        : null,
      values.chatworkRoomId !== undefined
        ? {
            key: 'chatwork_room_id',
            value: normalizeChatworkRoomIds(values.chatworkRoomId).join(','),
            description: 'ChatWork room IDs for scheduled post failure notifications',
          }
        : null,
      values.chatworkRoomName !== undefined
        ? {
            key: 'chatwork_room_name',
            value: values.chatworkRoomName.trim(),
            description: 'Display name for ChatWork scheduled post failure notification rooms',
          }
        : null,
      values.reportRoomId !== undefined
        ? {
            key: 'fact_check_alert_chatwork_room_id',
            value: normalizeChatworkRoomIds(values.reportRoomId).join(','),
            description: 'ChatWork room IDs for fact-check alerts',
          }
        : null,
      values.reportNotifyMode !== undefined
        ? {
            key: 'fact_check_notify_mode',
            value: values.reportNotifyMode,
            description: 'Fact-check ChatWork notification mode',
          }
        : null,
    ].filter((setting): setting is { key: string; value: string; description: string } =>
      Boolean(setting)
    );

    if (values.serpApiKey?.trim()) {
      apiKeyManager.setApiKey('serpapi', values.serpApiKey.trim());
    }

    for (const setting of settingsToSave) {
      const { error } = await supabase
        .from('app_settings')
        .upsert(
          {
            ...ownership,
            key: setting.key,
            value: setting.value,
            description: setting.description,
          },
          { onConflict: 'user_id,key' }
        );

      if (error) {
        console.error(`Failed to save ${setting.key}:`, error);
        toast.error('設定の保存に失敗しました');
        return;
      }
    }

    setSaved(true);
    toast.success('設定を保存しました');
    setTimeout(() => setSaved(false), 3000);
  };

  return {
    settings,
    updateSettings,
    saved,
    loaded,
    saveSettings,
  };
};

export const SearchApiSettings: React.FC = () => {
  const { settings, updateSettings, saved, saveSettings } = useApiKeySettings();

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">必須</span>
        <h3 className="text-base font-semibold text-gray-900">記事作成に必要な検索API</h3>
      </div>

      <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="font-semibold text-gray-900">キーワード検索API設定</h4>
            <p className="mt-1 text-sm text-gray-600">
              記事作成時のキーワード検索と競合記事の確認に使用します。
            </p>
          </div>
          <a
            href="https://serpapi.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm text-blue-600 hover:text-blue-700"
          >
            SerpAPI
            <ExternalLink className="h-4 w-4" />
          </a>
        </div>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">SerpAPI Key</span>
          <input
            type="password"
            value={settings.serpApiKey}
            onChange={(event) => updateSettings({ serpApiKey: event.target.value })}
            placeholder="SerpAPI Keyを入力"
            className="input-field w-full font-mono text-sm"
          />
        </label>
      </div>

      <div className="rounded-lg border border-blue-100 bg-blue-50 p-4">
        <h4 className="text-sm font-semibold text-blue-900">簡単な設定手順</h4>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6 text-blue-900">
          <li>SerpAPIのサイトでアカウントを作成します。</li>
          <li>ダッシュボードでAPI Keyをコピーします。</li>
          <li>上の入力欄にAPI Keyを貼り付けて保存します。</li>
          <li>保存後、記事作成時のキーワード検索と競合確認が使えるようになります。</li>
        </ol>
      </div>

      <button
        type="button"
        onClick={() => saveSettings({ serpApiKey: settings.serpApiKey })}
        className="btn-primary inline-flex items-center gap-2"
      >
        <Check className="h-4 w-4" />
        保存
      </button>

      {saved && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          検索API設定を保存しました。
        </div>
      )}
    </div>
  );
};

export const ChatWorkNotificationSettings: React.FC = () => {
  const { settings, updateSettings, saved, loaded, saveSettings } = useApiKeySettings();
  const factCheckAllowed = useAuthStore((state) => state.account?.feature_flags?.fact_check !== false);

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-600">任意</span>
        <h3 className="text-base font-semibold text-gray-900">予約投稿の通知設定</h3>
      </div>

      <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="font-semibold text-gray-900">ChatWork通知設定</h4>
            <p className="mt-1 text-sm text-gray-600">
              投稿の失敗や予約実行エラー、記事の詳細レポートをChatWorkで受け取る場合に設定します。担当者へのレビュー通知の宛先は、各予約投稿で設定します。
            </p>
          </div>
          <a
            href="https://www.chatwork.com/service/packages/chatwork/subpackages/api/token.php"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm text-blue-600 hover:text-blue-700"
          >
            APIトークン
            <ExternalLink className="h-4 w-4" />
          </a>
        </div>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">ChatWork API Token</span>
          <input
            type="password"
            value={settings.chatworkApiToken}
            onChange={(event) => updateSettings({ chatworkApiToken: event.target.value })}
            placeholder="ChatWork API Tokenを入力"
            className="input-field w-full font-mono text-sm"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">エラー通知先ルームID</span>
          <input
            type="text"
            value={settings.chatworkRoomId}
            onChange={(event) => updateSettings({ chatworkRoomId: event.target.value })}
            placeholder="例: https://www.chatwork.com/#!rid123456789"
            className="input-field w-full"
          />
          <span className="mt-1 block text-xs text-gray-500">
            ChatWorkのルームURLまたはルームIDを入力できます。複数の通知先はカンマまたは改行で区切れます。保存時にルームIDへ自動変換します。
          </span>
        </label>

        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">エラー通知先ルーム名（管理用）</span>
          <input
            type="text"
            value={settings.chatworkRoomName}
            onChange={(event) => updateSettings({ chatworkRoomName: event.target.value })}
            placeholder="例: アマゴ工芸 運用連絡"
            className="input-field w-full"
          />
          <span className="mt-1 block text-xs text-gray-500">
            ChatWorkへは送信されず、アプリ内で通知先を判別するためだけに使います。
          </span>
        </label>

      </div>

      {factCheckAllowed && (
        <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-4">
          <div>
            <h4 className="font-semibold text-gray-900">詳細レポート（社内向け）</h4>
            <p className="mt-1 text-sm text-gray-600">
              ファクトチェックの結果・文字数・使ったAI・推定費用などを送ります。担当者へのレビュー通知とは別に送ります。
            </p>
          </div>

          <label className="block">
            <span className="mb-1 block text-sm font-medium text-gray-700">詳細レポートの通知先ルームID</span>
            <input
              type="text"
              value={settings.reportRoomId}
              onChange={(event) => updateSettings({ reportRoomId: event.target.value })}
              placeholder="例: https://www.chatwork.com/#!rid123456789"
              className="input-field w-full"
            />
            <span className="mt-1 block text-xs text-gray-500">
              ルームURLまたはルームIDを入力できます（複数はカンマ区切り）。空欄の場合は、上のエラー通知先ルームへ送ります。
            </span>
          </label>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-700">詳細レポートを送るとき</legend>
            {REPORT_NOTIFY_MODES.map((mode) => (
              <label key={mode.value} className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="radio"
                  name="report_notify_mode"
                  checked={settings.reportNotifyMode === mode.value}
                  onChange={() => updateSettings({ reportNotifyMode: mode.value })}
                  className="h-4 w-4 text-blue-600"
                />
                <span>{mode.label}</span>
              </label>
            ))}
          </fieldset>
        </div>
      )}

      <button
        type="button"
        onClick={() => saveSettings({
          chatworkApiToken: settings.chatworkApiToken,
          chatworkRoomId: settings.chatworkRoomId,
          chatworkRoomName: settings.chatworkRoomName,
          ...(factCheckAllowed
            ? { reportRoomId: settings.reportRoomId, reportNotifyMode: settings.reportNotifyMode }
            : {}),
        })}
        disabled={!loaded}
        className="btn-primary inline-flex items-center gap-2 disabled:opacity-50"
      >
        <Check className="h-4 w-4" />
        保存
      </button>

      {saved && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          ChatWork通知設定を保存しました。
        </div>
      )}
    </div>
  );
};

export const ApiKeySettings: React.FC = () => (
  <div className="space-y-8">
    <SearchApiSettings />
    <ChatWorkNotificationSettings />
  </div>
);
