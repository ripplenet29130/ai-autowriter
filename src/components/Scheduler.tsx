import React, { useState, useEffect, useMemo } from 'react';
import { AlertCircle, Calendar, Globe, Clock, Tag, Trash2, Edit2, Power, MessageSquare, Zap, ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { scheduleService } from '../services/scheduleService';
import { supabaseSchedulerService } from '../services/supabaseSchedulerService';
import { supabase } from '../services/supabaseClient';
import { ChatworkRecipient, ScheduleSetting } from '../types';
import { useAppStore } from '../store/useAppStore';
import { PromptSetManager } from './AIGenerator/PromptSetManager';
import { formatSharedTone, getSharedToneDescription, normalizeSharedTone, sharedToneOptions } from '../shared/toneOptions';
import { getAiModelOptions, getAiModelTierLabel, normalizeAiModel } from '../shared/aiModelCatalog';
import toast from 'react-hot-toast';
import { Play } from 'lucide-react';

type ExecutionHistoryRow = {
  id: string;
  schedule_id?: string | null;
  executed_at: string;
  keyword_used?: string | null;
  article_title?: string | null;
  wordpress_post_id?: string | null;
  status?: string | null;
  error_message?: string | null;
  cost_breakdown?: any;
  wordpress_configs?: {
    name?: string | null;
    url?: string | null;
  } | null;
};

const DEFAULT_CHATWORK_TEMPLATE = `{recipients}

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

const WEEKDAY_OPTIONS = [
  { value: 1, label: '月曜日', shortLabel: '月' },
  { value: 2, label: '火曜日', shortLabel: '火' },
  { value: 3, label: '水曜日', shortLabel: '水' },
  { value: 4, label: '木曜日', shortLabel: '木' },
  { value: 5, label: '金曜日', shortLabel: '金' },
  { value: 6, label: '土曜日', shortLabel: '土' },
  { value: 0, label: '日曜日', shortLabel: '日' },
] as const;

const getWeekdayLabel = (day?: number | null): string => (
  WEEKDAY_OPTIONS.find((option) => option.value === day)?.label || ''
);

const getProviderModelOptions = (provider: string): string[] => {
  return getAiModelOptions(provider).map((option) => option.value);
};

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

export const Scheduler: React.FC = () => {
  const { aiConfigs, wordPressConfigs, keywordSets, titleSets, promptSets, loadKeywordSets, loadTitleSets, loadPromptSets } = useAppStore();
  const [schedules, setSchedules] = useState<ScheduleSetting[]>([]);
  const [usedKeywordsMap, setUsedKeywordsMap] = useState<Record<string, string[]>>({});
  const [usedTitlesMap, setUsedTitlesMap] = useState<Record<string, string[]>>({});
  // スケジュール一覧のターゲットキーワード／タイトルの開閉（初期は閉じる）
  // 2026-11-13 一覧が長くなって分かりにくいとの声
  const [openTargetLists, setOpenTargetLists] = useState<Record<string, boolean>>({});
  const toggleTargetList = (key: string) =>
    setOpenTargetLists((prev) => ({ ...prev, [key]: !prev[key] }));
  const [lastExecutionMap, setLastExecutionMap] = useState<Record<string, string | null>>({});
  const [executionHistory, setExecutionHistory] = useState<ExecutionHistoryRow[]>([]);
  const [selectedFailedHistoryIds, setSelectedFailedHistoryIds] = useState<string[]>([]);
  const [retryingHistoryIds, setRetryingHistoryIds] = useState<string[]>([]);
  const [isDeletingFailedHistory, setIsDeletingFailedHistory] = useState(false);
  const [loading, setLoading] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleSetting | null>(null);
  const [isPromptManagerOpen, setIsPromptManagerOpen] = useState(false);
  const [useDefaultAiConfig, setUseDefaultAiConfig] = useState(true);
  const [selectedAiProvider, setSelectedAiProvider] = useState('');
  const [selectedAiModel, setSelectedAiModel] = useState('');

  // Form state
  const [formData, setFormData] = useState({
    ai_config_id: '',
    ai_provider_override: '',
    ai_model_override: '',
    wp_config_id: '',
    generation_mode: 'keyword' as 'keyword' | 'title' | 'both',
    keyword: '',
    keyword_set_id: '',
    title_set_id: '',
    post_time: '09:00',
    frequency: '毎日',
    weekly_day: null as number | null,
    monthly_days: [] as number[],
    post_status: 'draft' as 'publish' | 'draft',
    start_date: '',
    end_date: '',
    chatwork_room_id: '',
    chatwork_room_name: '',
    chatwork_message_template: DEFAULT_CHATWORK_TEMPLATE,
    chatwork_recipients: [] as ChatworkRecipient[],
    chatwork_notify_on_review: true,
    chatwork_review_permission: 'edit' as 'view' | 'comment' | 'edit',
    chatwork_review_expires_days: 0,
    prompt_set_id: '',
    target_word_count: 2000,
    writing_tone: 'casual',
    status: true,
    enable_fact_check: true,
    fact_check_note: '',
    fact_check_auto_fix_enabled: false,
    fact_check_alert_chatwork_room_id: '',
    fact_check_notify_on_anomaly: true,
    fact_check_notify_on_every_run: false,
    image_generation_enabled: false,
    images_per_article: 0,
    quality_mode: 'high' as 'high' | 'standard',
    append_references: false,
    length_mode: 'auto' as 'auto' | 'fixed',
    pipeline_mode: 'classic' as 'classic' | 'v2',
  });

  const timeOptions = useMemo(() => {
    const options: string[] = [];
    for (let hour = 0; hour < 24; hour += 1) {
      for (let minute = 0; minute < 60; minute += 10) {
        options.push(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
      }
    }

    // Keep legacy values visible while editing old schedules.
    if (formData.post_time && !options.includes(formData.post_time)) {
      options.push(formData.post_time);
      options.sort();
    }

    return options;
  }, [formData.post_time]);

  const activeAiConfig = useMemo(
    () => aiConfigs.find((config) => config.isActive) || aiConfigs[0],
    [aiConfigs]
  );

  const aiProviderOptions = useMemo(() => {
    return Array.from(new Set(aiConfigs.map((config) => config.provider)));
  }, [aiConfigs]);

  const aiModelOptions = useMemo(() => {
    if (!selectedAiProvider) {
      return [];
    }

    const models = [...getProviderModelOptions(selectedAiProvider)];
    if (selectedAiModel && !models.includes(selectedAiModel)) {
      models.push(selectedAiModel);
    }

    return models.map((model) => ({
      provider: selectedAiProvider,
      model
    }));
  }, [selectedAiProvider, selectedAiModel]);

  const formatAiProvider = (provider: string) => (
    provider === 'openai' ? 'OpenAI' :
      provider === 'claude' ? 'Anthropic Claude' :
        provider === 'gemini' ? 'Google Gemini' : provider
  );

  // Load schedules and keyword sets on mount
  useEffect(() => {
    loadSchedules();
    loadKeywordSets();
    loadTitleSets();
    loadPromptSets();
    loadExecutionHistory();
  }, []);

  useEffect(() => {
    const hasRunningExecution = executionHistory.some((history) => history.status === 'running');
    if (!hasRunningExecution) return;

    const intervalId = window.setInterval(() => {
      void Promise.all([loadSchedules(), loadExecutionHistory()]);
    }, 10000);

    return () => window.clearInterval(intervalId);
  }, [executionHistory]);

  useEffect(() => {
    if (aiConfigs.length === 0) return;
    const base = activeAiConfig || aiConfigs[0];
    if (!base) return;

    if (!selectedAiProvider) setSelectedAiProvider(base.provider);
    if (!selectedAiModel) setSelectedAiModel(normalizeAiModel(base.provider, base.model));

    if (!formData.ai_config_id && base.id) {
      setFormData((prev) => ({ ...prev, ai_config_id: base.id || '' }));
    }
  }, [aiConfigs, activeAiConfig, selectedAiProvider, selectedAiModel, formData.ai_config_id]);

  useEffect(() => {
    if (aiConfigs.length === 0) return;

    const base = activeAiConfig || aiConfigs[0];
    if (!base) return;

    if (useDefaultAiConfig) {
      if (base.id) {
        setFormData((prev) => {
          const next = {
            ai_config_id: base.id || '',
            ai_provider_override: '',
            ai_model_override: '',
          };
          if (
            prev.ai_config_id === next.ai_config_id &&
            prev.ai_provider_override === next.ai_provider_override &&
            prev.ai_model_override === next.ai_model_override
          ) {
            return prev;
          }
          return { ...prev, ...next };
        });
      }
      if (selectedAiProvider !== base.provider) {
        setSelectedAiProvider(base.provider);
      }
      const normalizedBaseModel = normalizeAiModel(base.provider, base.model);
      if (selectedAiModel !== normalizedBaseModel) {
        setSelectedAiModel(normalizedBaseModel);
      }
      return;
    }

    if (!selectedAiProvider) return;

    if (!selectedAiModel) {
      const firstModel = getProviderModelOptions(selectedAiProvider)[0] || '';
      if (firstModel) {
        setSelectedAiModel(firstModel);
      }
      return;
    }

    const byProvider = aiConfigs.find((c) => c.provider === selectedAiProvider);
    const target = byProvider || activeAiConfig || aiConfigs[0];
    if (!target) return;

    setFormData((prev) => {
      const next = {
        ai_config_id: target.id || prev.ai_config_id,
        ai_provider_override: selectedAiProvider,
        ai_model_override: selectedAiModel,
      };

      if (
        prev.ai_config_id === next.ai_config_id &&
        prev.ai_provider_override === next.ai_provider_override &&
        prev.ai_model_override === next.ai_model_override
      ) {
        return prev;
      }
      return { ...prev, ...next };
    });
  }, [useDefaultAiConfig, aiConfigs, activeAiConfig, selectedAiProvider, selectedAiModel]);

  const loadExecutionHistory = async () => {
    try {
      const rows = await supabaseSchedulerService.getExecutionHistory(8);
      setExecutionHistory(rows as ExecutionHistoryRow[]);
      setSelectedFailedHistoryIds((prev) => {
        const validIds = new Set((rows as ExecutionHistoryRow[])
          .filter((row) => row.status === 'failed')
          .map((row) => row.id));
        return prev.filter((id) => validIds.has(id));
      });
    } catch (error) {
      console.error('Failed to load execution history:', error);
      setExecutionHistory([]);
      setSelectedFailedHistoryIds([]);
    }
  };


  const loadSchedules = async () => {
    try {
      setLoading(true);
      const data = await scheduleService.getSchedules();
      setSchedules(data);

      // Fetch used keywords and last execution for each schedule
      const keywordsMap: Record<string, string[]> = {};
      const titlesMap: Record<string, string[]> = {};
      const executionsMap: Record<string, string | null> = {};
      await Promise.all(data.map(async (schedule) => {
        if (schedule.id) {
          const [usedKw, usedTitles, lastRun] = await Promise.all([
            scheduleService.getUsedKeywords(schedule.id),
            scheduleService.getUsedTitles(schedule.id),
            scheduleService.getLastExecution(schedule.id)
          ]);
          keywordsMap[schedule.id] = usedKw;
          titlesMap[schedule.id] = usedTitles;
          executionsMap[schedule.id] = lastRun;
        }
      }));
      setUsedKeywordsMap(keywordsMap);
      setUsedTitlesMap(titlesMap);
      setLastExecutionMap(executionsMap);

    } catch (error) {
      console.error('Failed to load schedules:', error);
      toast.error('スケジュールの読み込みに失敗しました');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const submitData = {
      ...formData,
      weekly_day: formData.frequency === '毎週' ? formData.weekly_day : null,
      monthly_days: formData.frequency === '毎月'
        ? [...new Set(formData.monthly_days)].sort((a, b) => a - b)
        : null,
      ai_provider_override: useDefaultAiConfig ? '' : selectedAiProvider,
      ai_model_override: useDefaultAiConfig ? '' : selectedAiModel,
      target_word_count: Math.min(Math.max(formData.target_word_count || 2000, 500), 3000),
      chatwork_room_id: normalizeChatworkRoomIds(formData.chatwork_room_id).join(','),
      chatwork_room_name: formData.chatwork_room_name.trim(),
      chatwork_recipients: formData.chatwork_recipients
        .map((recipient) => ({ name: recipient.name.trim(), accountId: recipient.accountId.trim() }))
        .filter((recipient) => recipient.name || recipient.accountId),
      fact_check_note: '',
      fact_check_auto_fix_enabled: null as any,
      fact_check_alert_chatwork_room_id: '',
      fact_check_notify_on_anomaly: null as any,
      fact_check_notify_on_every_run: null as any,
    };

    // Validation
    if (!submitData.ai_config_id) {
      toast.error('AI設定を選択してください');
      return;
    }
    if (!useDefaultAiConfig && (!submitData.ai_provider_override || !submitData.ai_model_override)) {
      toast.error('AIモデルを選択してください');
      return;
    }
    if (!submitData.wp_config_id) {
      toast.error('WordPress設定を選択してください');
      return;
    }
    if (schedules.some((schedule) => schedule.wp_config_id === submitData.wp_config_id && schedule.id !== editingSchedule?.id)) {
      toast.error('このWordPress設定には既に予約投稿スケジュールがあります。既存のスケジュールを編集してください。');
      return;
    }
    const minute = Number(submitData.post_time.split(':')[1]);
    if (!Number.isFinite(minute) || minute % 10 !== 0) {
      toast.error('投稿時刻は10分単位で選択してください');
      return;
    }
    if (submitData.frequency === '毎月' && (!submitData.monthly_days || submitData.monthly_days.length === 0)) {
      toast.error('毎月の投稿日を1日以上選択してください');
      return;
    }
    if (submitData.frequency === '毎週' && (submitData.weekly_day == null || !Number.isInteger(submitData.weekly_day) || submitData.weekly_day < 0 || submitData.weekly_day > 6)) {
      toast.error('毎週の曜日を選択してください');
      return;
    }

    // Validate based on generation mode
    if (submitData.generation_mode === 'keyword' || submitData.generation_mode === 'both') {
      if (!submitData.keyword.trim()) {
        toast.error('キーワードセットを選択してください');
        return;
      }
    }

    if (submitData.generation_mode === 'title' || submitData.generation_mode === 'both') {
      if (!submitData.title_set_id) {
        toast.error('タイトルセットを選択してください');
        return;
      }
    }

    try {
      setLoading(true);

      if (editingSchedule) {
        await scheduleService.updateSchedule(editingSchedule.id!, submitData);
        toast.success('スケジュールを更新しました');
      } else {
        await scheduleService.createSchedule(submitData);
        toast.success('スケジュールを作成しました');
      }

      await Promise.all([loadSchedules(), loadExecutionHistory()]);
      resetForm();
    } catch (error) {
      console.error('Failed to save schedule:', error);
      const message = error instanceof Error ? error.message : 'スケジュールの保存に失敗しました';
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const handleEdit = (schedule: ScheduleSetting) => {
    const selectedConfig = aiConfigs.find((config) => config.id === schedule.ai_config_id);
    const hasAiOverride = Boolean(schedule.ai_provider_override || schedule.ai_model_override);
    const isUsingDefault = !hasAiOverride && Boolean(activeAiConfig?.id && schedule.ai_config_id === activeAiConfig.id);
    const overrideProvider = schedule.ai_provider_override || selectedConfig?.provider || activeAiConfig?.provider || '';
    const fallbackModels = getProviderModelOptions(overrideProvider);
    const overrideModel = normalizeAiModel(overrideProvider, schedule.ai_model_override
      || selectedConfig?.model
      || activeAiConfig?.model
      || fallbackModels[0]
      || '');

    const notifyMode = schedule.fact_check_notify_on_every_run
      ? 'every'
      : 'anomaly';

    setUseDefaultAiConfig(isUsingDefault);
    setSelectedAiProvider(overrideProvider);
    setSelectedAiModel(overrideModel);

    setEditingSchedule(schedule);
    setFormData({
      ai_config_id: schedule.ai_config_id,
      ai_provider_override: schedule.ai_provider_override || '',
      ai_model_override: schedule.ai_model_override || '',
      wp_config_id: schedule.wp_config_id,
      generation_mode: (schedule as any).generation_mode || 'keyword',
      keyword: schedule.keyword,
      keyword_set_id: (schedule as any).keyword_set_id || '',
      title_set_id: (schedule as any).title_set_id || '',
      post_time: schedule.post_time,
      frequency: schedule.frequency,
      weekly_day: Number.isInteger(schedule.weekly_day)
        ? Number(schedule.weekly_day)
        : null,
      monthly_days: Array.isArray(schedule.monthly_days) && schedule.monthly_days.length > 0
        ? schedule.monthly_days
        : [],
      post_status: schedule.post_status,
      start_date: schedule.start_date || '',
      end_date: schedule.end_date || '',
      chatwork_room_id: schedule.chatwork_room_id || '',
      chatwork_room_name: schedule.chatwork_room_name || '',
      chatwork_message_template: schedule.chatwork_message_template || DEFAULT_CHATWORK_TEMPLATE,
      chatwork_recipients: schedule.chatwork_recipients || [],
      chatwork_notify_on_review: schedule.chatwork_notify_on_review ?? true,
      chatwork_review_permission: schedule.chatwork_review_permission || 'edit',
      chatwork_review_expires_days: schedule.chatwork_review_expires_days ?? 0,
      prompt_set_id: schedule.prompt_set_id || '',
      target_word_count: Math.min(schedule.target_word_count || 2000, 3000),
      writing_tone: normalizeSharedTone(schedule.writing_tone),
      status: schedule.status,
      enable_fact_check: true,
      fact_check_note: '',
      fact_check_auto_fix_enabled: false,
      fact_check_alert_chatwork_room_id: schedule.fact_check_alert_chatwork_room_id || '',
      fact_check_notify_on_anomaly: notifyMode === 'anomaly',
      fact_check_notify_on_every_run: notifyMode === 'every',
      image_generation_enabled: schedule.image_generation_enabled ?? false,
      images_per_article: schedule.images_per_article ?? 0,
      quality_mode: schedule.quality_mode === 'standard' ? 'standard' : 'high',
      append_references: schedule.append_references ?? false,
      // 列が無い・値が無い既存スケジュールは文字数指定のまま
      length_mode: schedule.length_mode === 'auto' ? 'auto' : 'fixed',
      pipeline_mode: schedule.pipeline_mode === 'v2' ? 'v2' : 'classic',
    });
    // Scroll to top to show the form
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };


  useEffect(() => {
    const targetId = localStorage.getItem('scheduler_edit_schedule_id');
    if (!targetId || schedules.length === 0) return;

    const target = schedules.find((item) => item.id === targetId);
    if (target) {
      handleEdit(target);
    }

    localStorage.removeItem('scheduler_edit_schedule_id');
  }, [schedules]);
  const handleDelete = async (id: string) => {
    if (!confirm('このスケジュールを削除しますか？')) return;

    try {
      setLoading(true);
      await scheduleService.deleteSchedule(id);
      toast.success('スケジュールを削除しました');
      await loadSchedules();
    } catch (error) {
      console.error('Failed to delete schedule:', error);
      toast.error('スケジュールの削除に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  // 予約投稿で次に使えるタイトル/キーワードの残数（scheduler-executor の選択ルールと同じ）
  const getScheduleStock = (schedule: ScheduleSetting) => {
    const mode = (schedule as any).generation_mode || 'keyword';
    const keywords = schedule.keyword ? schedule.keyword.split(',').map(k => k.trim()).filter(k => k) : [];
    const titleSetId = schedule.title_set_id || (schedule as any).title_set_id;
    const usesTitleSet = Boolean(titleSetId && (mode === 'title' || mode === 'both' || keywords.length === 0));
    if (usesTitleSet) {
      const titleSet = titleSets.find(s => s.id === titleSetId);
      if (!titleSet) return null;
      const used = new Set((schedule.id ? usedTitlesMap[schedule.id] || [] : []).map(t => String(t).trim()));
      const remaining = titleSet.titles.filter(t => String(t).trim() && !used.has(String(t).trim())).length;
      return { kind: 'タイトル' as const, total: titleSet.titles.length, remaining };
    }
    if (keywords.length === 0) return null;
    const used = new Set(schedule.id ? usedKeywordsMap[schedule.id] || [] : []);
    return { kind: 'キーワード' as const, total: keywords.length, remaining: keywords.filter(k => !used.has(k)).length };
  };

  const handleToggleStatus = async (schedule: ScheduleSetting) => {
    if (!schedule.status) {
      const stock = getScheduleStock(schedule);
      if (stock && stock.remaining === 0) {
        toast.error(`未使用の${stock.kind}がありません。${stock.kind}を追加するか、消化済みを解除してから有効にしてください。`);
        return;
      }
    }
    try {
      await scheduleService.toggleScheduleStatus(schedule.id!);
      toast.success(schedule.status ? 'スケジュールを無効にしました' : 'スケジュールを有効にしました');
      await loadSchedules();
    } catch (error) {
      console.error('Failed to toggle status:', error);
      toast.error('ステータスの変更に失敗しました');
    }
  };

  const handleRunNow = async (scheduleId: string) => {
    const schedule = schedules.find(s => s.id === scheduleId);
    if (!schedule) return;

    if (!confirm(`${schedule.post_time} のスケジュールを今すぐ実行しますか？\n(キーワードの消費と記事生成が行われます)`)) return;

    const loadingToast = toast.loading('スケジューラーを実行中...');
    try {
      const result = await supabaseSchedulerService.triggerScheduler(true, scheduleId);
      console.log('Manual trigger result:', result);
      toast.success('実行を開始しました。生成には数分かかることがあります。結果は実行履歴に反映されます。', { id: loadingToast });
      [5000, 30000, 90000].forEach((delayMs) => {
        setTimeout(() => {
          void Promise.all([loadSchedules(), loadExecutionHistory()]);
        }, delayMs);
      });
    } catch (error: any) {
      console.error('Failed to trigger scheduler:', error);
      toast.error(`実行に失敗しました: ${error.message}`, { id: loadingToast });
    }
  };

  const resetForm = () => {
    setUseDefaultAiConfig(true);
    setSelectedAiProvider(activeAiConfig?.provider || '');
    setSelectedAiModel(activeAiConfig?.model || '');
    setFormData({
      ai_config_id: activeAiConfig?.id || '',
      ai_provider_override: '',
      ai_model_override: '',
      wp_config_id: '',
      generation_mode: 'keyword',
      keyword: '',
      keyword_set_id: '',
      title_set_id: '',
      post_time: '09:00',
      frequency: '毎日',
      weekly_day: null,
      monthly_days: [],
      post_status: 'draft',
      start_date: '',
      end_date: '',
      chatwork_room_id: '',
      chatwork_room_name: '',
      chatwork_message_template: DEFAULT_CHATWORK_TEMPLATE,
      chatwork_recipients: [],
      chatwork_notify_on_review: true,
      chatwork_review_permission: 'edit',
      chatwork_review_expires_days: 0,
      prompt_set_id: '',
      target_word_count: 2000,
      writing_tone: 'casual',
      status: true,
      enable_fact_check: true,
      fact_check_note: '',
      fact_check_auto_fix_enabled: false,
      fact_check_alert_chatwork_room_id: '',
      fact_check_notify_on_anomaly: true,
      fact_check_notify_on_every_run: false,
      image_generation_enabled: false,
      images_per_article: 0,
      quality_mode: 'high',
      append_references: false,
      length_mode: 'auto',
      pipeline_mode: 'classic',
    });
    setEditingSchedule(null);
  };

  const getWordPressName = (wpConfigId: string) => {
    const config = wordPressConfigs.find(c => c.id === wpConfigId);
    return config?.name || 'Unknown';
  };

  const getAIName = (aiConfigId: string) => {
    const config = aiConfigs.find(c => c.id === aiConfigId);
    if (!config) return 'Unknown AI';
    const label = config.provider === 'openai' ? 'OpenAI' :
      config.provider === 'claude' ? 'Anthropic Claude' :
        config.provider === 'gemini' ? 'Google Gemini' : config.provider;
    return `${label} (${config.model})`;
  };

  const getScheduleAIName = (schedule: ScheduleSetting) => {
    if (schedule.ai_provider_override && schedule.ai_model_override) {
      return `${formatAiProvider(schedule.ai_provider_override)} (${schedule.ai_model_override})`;
    }
    return getAIName(schedule.ai_config_id);
  };

  const getPromptSetName = (promptSetId?: string) => {
    if (!promptSetId) return null;
    const ps = promptSets.find(p => p.id === promptSetId);
    return ps ? ps.name : null;
  };

  const handleRestoreKeyword = async (scheduleId: string, keyword: string) => {
    if (!confirm(`「${keyword}」を未使用に戻しますか？`)) return;
    try {
      await scheduleService.restoreKeyword(scheduleId, keyword);
      const refreshed = await scheduleService.getUsedKeywords(scheduleId);
      setUsedKeywordsMap((prev) => ({ ...prev, [scheduleId]: refreshed }));
      toast.success(`キーワードを復活しました: ${keyword}`);
    } catch (error: any) {
      console.error('Failed to restore keyword:', error);
      toast.error(`キーワードの復活に失敗しました: ${error.message || 'Unknown error'}`);
    }
  };

  const handleResetUsedKeywords = async (scheduleId: string, keywords: string[]) => {
    if (!confirm('このスケジュールのキーワード消化状態をすべて解除しますか？')) return;
    try {
      await scheduleService.resetUsedKeywords(scheduleId, keywords);
      const refreshed = await scheduleService.getUsedKeywords(scheduleId);
      setUsedKeywordsMap((prev) => ({ ...prev, [scheduleId]: refreshed }));
      toast.success('キーワード消化を解除しました');
    } catch (error: any) {
      console.error('Failed to reset used keywords:', error);
      toast.error(`キーワード消化の解除に失敗しました: ${error.message || 'Unknown error'}`);
    }
  };

  const handleRetryFailedExecution = async (history: ExecutionHistoryRow) => {
    if (!history.schedule_id) return;
    const target = history.keyword_used || history.article_title || '';
    if (!confirm(`「${target}」の記事をもう一度生成しますか？\n(同じキーワード・タイトルで作り直し、この失敗履歴は新しい実行に置き換わります)`)) return;

    setRetryingHistoryIds((prev) => [...prev, history.id]);
    const loadingToast = toast.loading('再生成を開始しています...');
    try {
      await supabaseSchedulerService.retryFailedExecution(history.schedule_id, history.id);
      toast.success('再生成を開始しました。生成には数分かかることがあります。結果は実行履歴に反映されます。', { id: loadingToast });
      [5000, 30000, 90000].forEach((delayMs) => {
        setTimeout(() => {
          void Promise.all([loadSchedules(), loadExecutionHistory()]);
        }, delayMs);
      });
    } catch (error: any) {
      console.error('Failed to retry execution:', error);
      toast.error(`再生成を開始できませんでした: ${error.message || 'Unknown error'}`, { id: loadingToast });
    } finally {
      setRetryingHistoryIds((prev) => prev.filter((id) => id !== history.id));
    }
  };

  const handleClearExecutionState = async (scheduleId: string) => {
    if (!confirm('このスケジュールの実行ロックを解除しますか？進行中扱いの実行は失敗扱いになります。')) return;

    const loadingToast = toast.loading('実行ロックを解除しています...');
    try {
      await supabaseSchedulerService.clearScheduleExecutionState(scheduleId);
      toast.success('実行ロックを解除しました', { id: loadingToast });
      await Promise.all([loadSchedules(), loadExecutionHistory()]);
    } catch (error: any) {
      console.error('Failed to clear execution state:', error);
      toast.error(`実行ロックの解除に失敗しました: ${error.message || 'Unknown error'}`, { id: loadingToast });
    }
  };

  const handleRestoreTitle = async (scheduleId: string, title: string) => {
    if (!confirm(`「${title}」を未使用に戻しますか？`)) return;
    try {
      await scheduleService.restoreTitle(scheduleId, title);
      const refreshed = await scheduleService.getUsedTitles(scheduleId);
      setUsedTitlesMap((prev) => ({ ...prev, [scheduleId]: refreshed }));
      toast.success(`タイトルを復活しました: ${title}`);
    } catch (error: any) {
      console.error('Failed to restore title:', error);
      toast.error(`タイトルの復活に失敗しました: ${error.message || 'Unknown error'}`);
    }
  };

  const handleMarkTitleUsed = async (scheduleId: string, title: string) => {
    if (!confirm(`「${title}」を使用済みにしますか？`)) return;
    try {
      await scheduleService.markTitleUsed(scheduleId, title);
      const refreshed = await scheduleService.getUsedTitles(scheduleId);
      setUsedTitlesMap((prev) => ({ ...prev, [scheduleId]: refreshed }));
      toast.success(`タイトルを使用済みにしました: ${title}`);
    } catch (error: any) {
      console.error('Failed to mark title used:', error);
      toast.error(`タイトルを使用済みにできませんでした: ${error.message || 'Unknown error'}`);
    }
  };

  const handleResetUsedTitles = async (scheduleId: string, titles: string[]) => {
    if (!confirm('このスケジュールのタイトル消化状態をすべて解除しますか？')) return;
    try {
      await scheduleService.resetUsedTitles(scheduleId, titles);
      const refreshed = await scheduleService.getUsedTitles(scheduleId);
      setUsedTitlesMap((prev) => ({ ...prev, [scheduleId]: refreshed }));
      toast.success('タイトル消化を解除しました');
    } catch (error: any) {
      console.error('Failed to reset used titles:', error);
      toast.error(`タイトル消化の解除に失敗しました: ${error.message || 'Unknown error'}`);
    }
  };

  const getNextExecutionDate = (schedule: ScheduleSetting): Date | null => {
    if (!schedule.status || !schedule.post_time) return null;

    const [hourStr, minuteStr] = schedule.post_time.split(':');
    const hour = Number(hourStr);
    const minute = Number(minuteStr);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

    const now = new Date();
    const startAt = schedule.start_date
      ? new Date(`${schedule.start_date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`)
      : null;
    const endAt = schedule.end_date ? new Date(`${schedule.end_date}T23:59:59`) : null;

    const normalizedFrequency = schedule.frequency === '毎日' ? 'daily'
      : schedule.frequency === '毎週' ? 'weekly'
        : schedule.frequency === '隔週' ? 'biweekly'
          : schedule.frequency === '毎月' ? 'monthly'
            : schedule.frequency;

    const buildDateAtTime = (base: Date): Date => {
      const d = new Date(base);
      d.setHours(hour, minute, 0, 0);
      return d;
    };

    const addDays = (base: Date, days: number): Date => {
      const d = new Date(base);
      d.setDate(d.getDate() + days);
      return d;
    };

    const addMonths = (base: Date, months: number): Date => {
      const d = new Date(base);
      d.setMonth(d.getMonth() + months);
      return d;
    };

    let next = buildDateAtTime(now);

    if (normalizedFrequency === 'daily') {
      if (next <= now) next = addDays(next, 1);
      if (startAt && next < startAt) next = new Date(startAt);
    } else if (normalizedFrequency === 'weekly') {
      const weeklyDay = schedule.weekly_day;
      if (Number.isInteger(weeklyDay) && Number(weeklyDay) >= 0 && Number(weeklyDay) <= 6) {
        let candidate: Date | null = null;
        for (let dayOffset = 0; dayOffset < 3660 && !candidate; dayOffset += 1) {
          const possible = addDays(buildDateAtTime(now), dayOffset);
          if (possible.getDay() !== weeklyDay) continue;
          if (possible <= now || (startAt && possible < startAt)) continue;
          candidate = possible;
        }
        if (!candidate) return null;
        next = candidate;
      } else {
        next = startAt ? new Date(startAt) : buildDateAtTime(now);
        if (next <= now) {
          for (let i = 0; i < 1000 && next <= now; i += 1) {
            next = addDays(next, 7);
          }
        }
      }
    } else if (normalizedFrequency === 'biweekly') {
      next = startAt ? new Date(startAt) : buildDateAtTime(now);
      if (next <= now) {
        for (let i = 0; i < 1000 && next <= now; i += 1) {
          next = addDays(next, 14);
        }
      }
    } else if (normalizedFrequency === 'monthly') {
      const monthlyDays = [...new Set(schedule.monthly_days || [])]
        .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31)
        .sort((a, b) => a - b);
      if (monthlyDays.length > 0) {
        let candidate: Date | null = null;
        for (let monthOffset = 0; monthOffset < 240 && !candidate; monthOffset += 1) {
          const monthBase = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1, hour, minute, 0, 0);
          for (const day of monthlyDays) {
            const possible = new Date(monthBase.getFullYear(), monthBase.getMonth(), day, hour, minute, 0, 0);
            if (possible.getMonth() !== monthBase.getMonth()) continue;
            if (possible <= now || (startAt && possible < startAt)) continue;
            candidate = possible;
            break;
          }
        }
        if (!candidate) return null;
        next = candidate;
      } else {
        next = startAt ? new Date(startAt) : buildDateAtTime(now);
        if (next <= now) {
          for (let i = 0; i < 240 && next <= now; i += 1) {
            next = addMonths(next, 1);
          }
        }
      }
    } else {
      if (next <= now) next = addDays(next, 1);
      if (startAt && next < startAt) next = new Date(startAt);
    }

    if (endAt && next > endAt) return null;
    return next;
  };

  const summarizeExecutionError = (message?: string | null): string => {
    const text = String(message || '').trim();
    if (!text) return '';
    if (text.includes('rest_cannot_create') || text.includes('投稿を編集する権限')) {
      return 'WordPressユーザーに投稿作成/編集権限がありません。ユーザー権限またはアプリケーションパスワードを確認してください。';
    }
    if (text.includes('401')) {
      return 'WordPress認証に失敗しています。ユーザー名、アプリケーションパスワード、権限を確認してください。';
    }
    if (text.includes('H3') || text.includes('小見出し') || text.includes('アウトライン')) {
      return '見出し構成の品質条件を満たせず、投稿を停止しました。';
    }
    return text.length > 180 ? `${text.slice(0, 180)}...` : text;
  };

  const getGenerationDebug = (history: ExecutionHistoryRow) => (
    history.cost_breakdown?.generation_debug || null
  );

  const toggleFailedHistorySelection = (id: string) => {
    setSelectedFailedHistoryIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleDeleteSelectedFailedHistory = async () => {
    if (selectedFailedHistoryIds.length === 0) return;
    if (!confirm(`選択した失敗履歴 ${selectedFailedHistoryIds.length}件を削除しますか？`)) return;

    setIsDeletingFailedHistory(true);
    try {
      await supabaseSchedulerService.deleteFailedExecutionHistory(selectedFailedHistoryIds);
      toast.success('選択した失敗履歴を削除しました');
      setSelectedFailedHistoryIds([]);
      await loadExecutionHistory();
    } catch (error) {
      console.error('Failed to delete failed execution history:', error);
      toast.error(error instanceof Error ? error.message : '失敗履歴の削除に失敗しました');
    } finally {
      setIsDeletingFailedHistory(false);
    }
  };

  // フィルタリングされたWordPress設定（アクティブのみ）
  const activeWordPressConfigs = wordPressConfigs.filter(config => config.isActive);
  const scheduledWpConfigIds = useMemo(
    () => new Set(
      schedules
        .filter((schedule) => schedule.id !== editingSchedule?.id)
        .map((schedule) => schedule.wp_config_id)
    ),
    [schedules, editingSchedule?.id]
  );
  const activeSchedules = useMemo(
    () => schedules.filter((schedule) => schedule.status),
    [schedules]
  );
  const inactiveSchedules = useMemo(
    () => schedules.filter((schedule) => !schedule.status),
    [schedules]
  );
  const sortedSchedules = useMemo(
    () => [...activeSchedules, ...inactiveSchedules],
    [activeSchedules, inactiveSchedules]
  );
  const failedExecutionHistory = useMemo(
    () => executionHistory.filter((history) => history.status === 'failed'),
    [executionHistory]
  );
  // 記事はできたが ChatWork に届かなかった通知
  const notificationFailures = useMemo(
    () => executionHistory
      .filter((history) => (history.cost_breakdown?.notification_errors || []).length > 0)
      .slice(0, 5),
    [executionHistory]
  );
  const visibleExecutionHistory = useMemo(
    () => executionHistory.filter((history) => ['failed', 'running'].includes(String(history.status || ''))),
    [executionHistory]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center space-x-3">
        <Calendar className="w-8 h-8 text-blue-600" />
        <div>
          <h2 className="text-2xl font-bold text-gray-900">自動投稿スケジューラー</h2>
          <p className="text-gray-600">
            記事生成設定をもとに、指定した時刻で自動生成・投稿します
          </p>
        </div>
      </div>

      {/* スケジュール作成フォーム */}
      <form onSubmit={handleSubmit} className="space-y-6">
        <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 space-y-6">
          <div>
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {editingSchedule ? '記事生成設定を編集' : '記事生成設定'}
            </h3>
            <p className="text-sm text-gray-600">
              AI、生成元、投稿先、文字数、文体を設定します
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input
                  type="checkbox"
                  id="use_default_ai_config"
                  checked={useDefaultAiConfig}
                  onChange={(e) => setUseDefaultAiConfig(e.target.checked)}
                  disabled={loading}
                />
                デフォルト（AI設定のアクティブ構成）を使用
              </label>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                生成に使用するAI
              </label>
              <select
                value={selectedAiProvider}
                onChange={(e) => {
                  const provider = e.target.value;
                  setSelectedAiProvider(provider);
                  const firstModel = getProviderModelOptions(provider)[0] || '';
                  setSelectedAiModel(firstModel);
                }}
                disabled={loading || useDefaultAiConfig}
                className="input-field"
              >
                {aiConfigs.length === 0 && <option value="">AI設定がありません</option>}
                {aiProviderOptions.map((provider) => (
                  <option key={provider} value={provider}>
                    {formatAiProvider(provider)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                生成に使用するモデル
              </label>
              <select
                value={selectedAiModel}
                onChange={(e) => {
                  setSelectedAiModel(e.target.value || '');
                }}
                disabled={loading || useDefaultAiConfig}
                className="input-field"
              >
                {aiModelOptions.length === 0 && <option value="">モデルがありません</option>}
                {aiModelOptions.map((item) => (
                  <option key={`${item.provider}::${item.model}`} value={item.model}>
                    {`${item.model}（${getAiModelTierLabel(item.model)}）`}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-xs text-gray-500 md:col-span-2">
              {useDefaultAiConfig
                ? 'AI設定でアクティブなAI/モデルをそのまま使います'
                : 'この画面のスケジュール実行時のみ、AIとモデルを上書きして使います'}
            </p>
            {aiConfigs.length === 0 && (
              <p className="text-xs text-red-500 md:col-span-2">
                登録されたAI設定がありません。「AI設定」から設定してください。
              </p>
            )}
          </div>

          {/* WordPress設定（1段下） */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              WordPress設定 <span className="text-red-500">*</span>
            </label>
            <select
              value={formData.wp_config_id}
              onChange={(e) => setFormData({ ...formData, wp_config_id: e.target.value })}
              className="input-field"
              required
            >
              <option value="">選択してください</option>
              {activeWordPressConfigs.map((config) => {
                const alreadyScheduled = scheduledWpConfigIds.has(config.id);
                return (
                  <option key={config.id} value={config.id} disabled={alreadyScheduled}>
                    {config.name} ({config.url}){alreadyScheduled ? ' - 設定済み' : ''}
                  </option>
                );
              })}
            </select>
            {activeWordPressConfigs.length === 0 && (
              <p className="text-xs text-red-500 mt-1">
                有効なWordPress設定がありません。「WordPress設定」から有効化してください。
              </p>
            )}
          </div>

          {/* プロンプトセット選択 (Independent Row) */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-sm font-medium text-gray-700">
                プロンプトセット（任意）
              </label>
              <button
                type="button"
                onClick={() => setIsPromptManagerOpen(true)}
                className="text-xs text-purple-600 font-bold hover:text-purple-800 flex items-center gap-1"
              >
                <Zap className="w-3 h-3" />
                管理・作成
              </button>
            </div>
            <select
              value={formData.prompt_set_id}
              onChange={(e) => setFormData({ ...formData, prompt_set_id: e.target.value })}
              className="input-field"
            >
              <option value="">指定なし（デフォルト設定を使用）</option>
              {promptSets.map((ps) => (
                <option key={ps.id} value={ps.id}>
                  {ps.name}
                </option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">
              記事生成時に適用するカスタム指示を選択できます
            </p>
          </div>

          {/* 生成モード選択 */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              生成モード <span className="text-red-500">*</span>
            </label>
            <div className="flex gap-3">
              <label className="flex items-center px-4 py-2 border-2 rounded-lg cursor-pointer transition-all hover:bg-gray-50 has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50">
                <input
                  type="radio"
                  name="generation_mode"
                  value="keyword"
                  checked={formData.generation_mode === 'keyword'}
                  onChange={(e) => setFormData({ ...formData, generation_mode: e.target.value as any })}
                  className="mr-2"
                />
                <span className="text-sm font-medium">キーワードから生成</span>
              </label>
              <label className="flex items-center px-4 py-2 border-2 rounded-lg cursor-pointer transition-all hover:bg-gray-50 has-[:checked]:border-purple-500 has-[:checked]:bg-purple-50">
                <input
                  type="radio"
                  name="generation_mode"
                  value="title"
                  checked={formData.generation_mode === 'title'}
                  onChange={(e) => setFormData({ ...formData, generation_mode: e.target.value as any })}
                  className="mr-2"
                />
                <span className="text-sm font-medium">タイトルから生成</span>
              </label>
              <label className="flex items-center px-4 py-2 border-2 rounded-lg cursor-pointer transition-all hover:bg-gray-50 has-[:checked]:border-green-500 has-[:checked]:bg-green-50">
                <input
                  type="radio"
                  name="generation_mode"
                  value="both"
                  checked={formData.generation_mode === 'both'}
                  onChange={(e) => setFormData({ ...formData, generation_mode: e.target.value as any })}
                  className="mr-2"
                />
                <span className="text-sm font-medium">両方使用</span>
              </label>
            </div>
          </div>

          {/* キーワードセット選択 */}
          {(formData.generation_mode === 'keyword' || formData.generation_mode === 'both') && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                キーワードセット <span className="text-red-500">*</span>
              </label>
              <select
                value={formData.keyword_set_id}
                onChange={(e) => {
                  const value = e.target.value;
                  const selectedSet = keywordSets.find(s => s.id === value);
                  if (selectedSet) {
                    setFormData({
                      ...formData,
                      keyword_set_id: value,
                      keyword: selectedSet.keywords.join(', ')
                    });
                  } else {
                    setFormData({ ...formData, keyword_set_id: '', keyword: '' });
                  }
                }}
                className="input-field"
                required={formData.generation_mode === 'keyword' || formData.generation_mode === 'both'}
              >
                <option value="">セットを選択してください...</option>
                {keywordSets.map((set) => (
                  <option key={set.id} value={set.id}>
                    {set.name} ({set.keywords.length}個のキーワード)
                  </option>
                ))}
              </select>
              {formData.keyword && (
                <div className="mt-2 p-3 bg-blue-50 rounded-lg border border-blue-200">
                  <p className="text-xs font-medium text-blue-900 mb-1">選択中のキーワード:</p>
                  <div className="flex flex-wrap gap-1">
                    {formData.keyword.split(',').map((kw, i) => (
                      <span key={i} className="px-2 py-0.5 bg-blue-100 text-blue-800 rounded text-xs">
                        {kw.trim()}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* タイトルセット選択 */}
          {(formData.generation_mode === 'title' || formData.generation_mode === 'both') && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                タイトルセット <span className="text-red-500">*</span>
              </label>
              <select
                value={formData.title_set_id}
                onChange={(e) => {
                  setFormData({ ...formData, title_set_id: e.target.value });
                }}
                className="input-field"
                required={formData.generation_mode === 'title' || formData.generation_mode === 'both'}
              >
                <option value="">セットを選択してください...</option>
                {titleSets.map((set) => (
                  <option key={set.id} value={set.id}>
                    {set.name} ({set.titles.length}個のタイトル)
                  </option>
                ))}
              </select>
              {formData.title_set_id && (() => {
                const selectedSet = titleSets.find(s => s.id === formData.title_set_id);
                return selectedSet && (
                  <div className="mt-2 p-3 bg-purple-50 rounded-lg border border-purple-200">
                    <p className="text-xs font-medium text-purple-900 mb-1">
                      選択中のタイトルセット ({selectedSet.titles.length}個):
                      <span className="ml-2 font-normal text-purple-700">※ここから自動的に選択されて投稿されます</span>
                    </p>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {selectedSet.titles.slice(0, 5).map((title, i) => (
                        <div key={i} className="text-xs text-purple-800 bg-purple-100 px-2 py-1 rounded">
                          {title}
                        </div>
                      ))}
                      {selectedSet.titles.length > 5 && (
                        <p className="text-xs text-purple-600 italic">...他 {selectedSet.titles.length - 5}個</p>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4">
            {/* 目標文字数 */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                文字数
              </label>
              <div className="flex gap-2 mb-2">
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, length_mode: 'auto' })}
                  className={`px-3 py-2 text-sm rounded-md border transition-colors ${formData.length_mode === 'auto'
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-purple-400'
                    }`}
                >
                  おまかせ（AIが決める）
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, length_mode: 'fixed' })}
                  className={`px-3 py-2 text-sm rounded-md border transition-colors ${formData.length_mode === 'fixed'
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-purple-400'
                    }`}
                >
                  文字数指定
                </button>
              </div>
              {formData.length_mode === 'auto' ? (
                <p className="text-xs leading-relaxed text-gray-500">
                  記事ごとに、検索意図と調査結果から AI が適切な文字数（1,500〜6,000字）と見出しの数を決めます。決めた文字数と理由は通知に載ります。長い記事は処理時間がかかり、見直しが省略されることがあります。
                </p>
              ) : (
              <>
              <div className="flex gap-2 mb-2">
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, target_word_count: 1000 })}
                  className={`px-3 py-2 text-sm rounded-md border transition-colors ${formData.target_word_count === 1000
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-purple-400'
                    }`}
                >
                  1,000字
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, target_word_count: 2000 })}
                  className={`px-3 py-2 text-sm rounded-md border transition-colors ${formData.target_word_count === 2000
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-purple-400'
                    }`}
                >
                  2,000字
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, target_word_count: 3000 })}
                  className={`px-3 py-2 text-sm rounded-md border transition-colors ${formData.target_word_count === 3000
                    ? 'bg-purple-600 text-white border-purple-600'
                    : 'bg-white text-gray-700 border-gray-300 hover:border-purple-400'
                    }`}
                >
                  3,000字
                </button>
              </div>
              <input
                type="number"
                value={formData.target_word_count}
                onChange={(e) => {
                  const value = parseInt(e.target.value, 10) || 2000;
                  setFormData({ ...formData, target_word_count: Math.min(value, 3000) });
                }}
                min="500"
                max="3000"
                step="100"
                className="input-field"
                placeholder="カスタム文字数を入力"
              />
              <p className="text-xs text-gray-500 mt-1">
                プリセットを選択するか、500〜3,000字の範囲で入力してください。文字数は目安として扱い、1.5倍を超えたときだけAIが短く書き直します
              </p>
              </>
              )}
            </div>

            {/* 文体（トーン） */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                文体（トーン）
              </label>
              <select
                value={formData.writing_tone}
                onChange={(e) => setFormData({ ...formData, writing_tone: e.target.value })}
                className="input-field"
              >
                {sharedToneOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <p className="mt-2 text-xs leading-relaxed text-gray-500">
                {getSharedToneDescription(formData.writing_tone)}
              </p>
            </div>

            {/* 品質モード */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                品質モード
              </label>
              <select
                value={formData.quality_mode}
                onChange={(e) => setFormData({ ...formData, quality_mode: e.target.value === 'standard' ? 'standard' : 'high' })}
                className="input-field"
              >
                <option value="high">高品質（本文と見直しに Gemini 3.1 Pro）</option>
                <option value="standard">標準（すべて基本モデル）</option>
              </select>
              <p className="mt-2 text-xs leading-relaxed text-gray-500">
                Gemini を使う場合に有効です。書く前に Google 検索で根拠を集め、高品質では本文の執筆と見直しに上位モデルを使います。無料キーでは Pro を使えないため、自動で基本モデルに切り替わります。
              </p>
            </div>

            {/* 記事の作り方（新方式はテスト中） */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                記事の作り方
              </label>
              <select
                value={formData.pipeline_mode}
                onChange={(e) => setFormData({ ...formData, pipeline_mode: e.target.value === 'v2' ? 'v2' : 'classic' })}
                className="input-field"
              >
                <option value="classic">今の方式（1回の実行の中で、構成案を作ってから見出しごとに書く）</option>
                <option value="v2">新方式・テスト中（広く調べてから、記事全体を1回で書き切る）</option>
              </select>
              <p className="mt-2 text-xs leading-relaxed text-gray-500">
                新方式は、上位記事の中身・Q&A サイトの悩み・公式情報を広く調べ、その材料で記事全体を1回で書き切ります。そのあと事実を Web 検索で確かめ、間違いを直します（標準: 調査・執筆・修正は Gemini、ファクトチェックは ChatGPT。AI 設定の「役割ごとの AI」で変えられます）。1回の実行には時間の上限があるため、調査・執筆・ファクトチェック・修正は別々の実行に分けて順番に進めます。1本あたり6〜7分かかります。「公開」を選んでいても、重大な誤りが残った記事や、確認を最後までできなかった記事は下書きで投稿します。Gemini の設定が必要です。
              </p>
            </div>

            {/* 参考資料 */}
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
                <input
                  type="checkbox"
                  checked={formData.append_references}
                  onChange={(e) => setFormData({ ...formData, append_references: e.target.checked })}
                  className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                記事末に参考資料を付ける
              </label>
              <p className="mt-2 text-xs leading-relaxed text-gray-500">
                根拠として使った出典（最大5件）を「参考資料」としてリンク付きで記事の最後に載せます。初期値は「載せない」です（載せない場合も、出典は新方式のジョブ結果で確認できます）。
              </p>
            </div>

          </div>
        </section>

        <section className="bg-white rounded-xl shadow-sm border border-blue-200 p-6 space-y-4">
            <div>
              <h3 className="text-lg font-semibold text-gray-900">投稿スケジュール設定</h3>
              <p className="text-sm text-gray-600 mt-1">
                記事をいつ、どの状態でWordPressへ投稿するかを指定します
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* 投稿時刻 */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  投稿時刻 <span className="text-red-500">*</span>
                </label>
                <select
                  value={formData.post_time}
                  onChange={(e) => setFormData({ ...formData, post_time: e.target.value })}
                  className="input-field"
                  required
                >
                  {timeOptions.map((time) => (
                    <option key={time} value={time}>
                      {time}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">10分単位で選択できます</p>
              </div>

              {/* 頻度 */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  投稿頻度 <span className="text-red-500">*</span>
                </label>
                <select
                  value={formData.frequency}
                  onChange={(e) => setFormData({ ...formData, frequency: e.target.value })}
                  className="input-field"
                >
                  <option value="毎日">毎日</option>
                  <option value="毎週">毎週</option>
                  <option value="隔週">隔週</option>
                  <option value="毎月">毎月</option>
                </select>
              </div>

              {formData.frequency === '毎月' && (
                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    毎月の投稿日 <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-7 sm:grid-cols-11 gap-2">
                    {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => {
                      const selected = formData.monthly_days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setFormData((current) => ({
                            ...current,
                            monthly_days: selected
                              ? current.monthly_days.filter((value) => value !== day)
                              : [...current.monthly_days, day].sort((a, b) => a - b),
                          }))}
                          className={`rounded-md border px-2 py-2 text-sm font-medium transition-colors ${
                            selected
                              ? 'border-blue-600 bg-blue-600 text-white'
                              : 'border-gray-300 bg-white text-gray-700 hover:border-blue-400'
                          }`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-gray-500 mt-2">
                    複数選択できます。例：1日と15日を選ぶと、毎月2回投稿します。
                  </p>
                </div>
              )}

              {formData.frequency === '毎週' && (
                <div className="md:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    毎週の曜日 <span className="text-red-500">*</span>
                  </label>
                  <div className="grid grid-cols-7 gap-2" role="group" aria-label="毎週の曜日">
                    {WEEKDAY_OPTIONS.map((option) => {
                      const selected = formData.weekly_day === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={selected}
                          title={option.label}
                          onClick={() => setFormData((current) => ({
                            ...current,
                            weekly_day: option.value,
                          }))}
                          className={`rounded-md border px-2 py-2 text-sm font-medium transition-colors ${
                            selected
                              ? 'border-blue-600 bg-blue-600 text-white'
                              : 'border-gray-300 bg-white text-gray-700 hover:border-blue-400'
                          }`}
                        >
                          {option.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-gray-500 mt-2">毎週投稿する曜日を1つ選択します。</p>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* 開始日 */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  開始日（任意）
                </label>
                <input
                  type="date"
                  value={formData.start_date}
                  onChange={(e) => setFormData({ ...formData, start_date: e.target.value })}
                  className="input-field"
                />
              </div>

              {/* 終了日 */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  終了日（任意）
                </label>
                <input
                  type="date"
                  value={formData.end_date}
                  onChange={(e) => setFormData({ ...formData, end_date: e.target.value })}
                  className="input-field"
                />
              </div>
            </div>

            <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              {/* 投稿状態 */}
              <div className="w-full md:max-w-sm">
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  投稿状態 <span className="text-red-500">*</span>
                </label>
                <select
                  value={formData.post_status}
                  onChange={(e) => setFormData({ ...formData, post_status: e.target.value as 'publish' | 'draft' })}
                  className="input-field"
                >
                  <option value="publish">公開</option>
                  <option value="draft">下書き</option>
                </select>
              </div>

              {/* スケジュール有効化 */}
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700 md:ml-auto md:justify-end md:pb-2">
                <input
                  type="checkbox"
                  id="status"
                  checked={formData.status}
                  onChange={(e) => setFormData({ ...formData, status: e.target.checked })}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <span>スケジュールを有効化</span>
              </label>
            </div>
        </section>

        <section className="bg-white rounded-xl shadow-sm border border-sky-200 p-6 space-y-4">
          <div><h3 className="text-lg font-semibold text-gray-900">ChatWorkレビュー通知</h3><p className="mt-1 text-sm text-gray-600">この予約投稿が完了したら、担当者へプレビュー共有リンクを送ります。</p></div>
          <div><label className="block text-sm font-medium text-gray-700 mb-1">通知先ルームIDまたはChatWorkルームURL</label><input value={formData.chatwork_room_id} onChange={(e) => setFormData({ ...formData, chatwork_room_id: e.target.value })} placeholder="例: https://www.chatwork.com/#!rid123456789" className="input-field" /><p className="mt-1 text-xs text-gray-500">複数の通知先はカンマまたは改行で区切れます。保存時にルームIDへ自動変換します。</p></div>
          <div><label className="block text-sm font-medium text-gray-700 mb-1">通知先ルーム名（管理用）</label><input value={formData.chatwork_room_name} onChange={(e) => setFormData({ ...formData, chatwork_room_name: e.target.value })} placeholder="例: アマゴ工芸 レビュー用" className="input-field" /><p className="mt-1 text-xs text-gray-500">ChatWorkへは送信されず、アプリ内で通知先を判別するためだけに表示します。</p></div>
          <div className="space-y-2"><p className="text-sm font-medium text-gray-700">宛先担当者（複数可）</p>{formData.chatwork_recipients.map((recipient, index) => <div key={index} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]"><input value={recipient.name} onChange={(e) => setFormData({ ...formData, chatwork_recipients: formData.chatwork_recipients.map((item, itemIndex) => itemIndex === index ? { ...item, name: e.target.value } : item) })} placeholder="担当者名" className="input-field" /><input value={recipient.accountId} onChange={(e) => setFormData({ ...formData, chatwork_recipients: formData.chatwork_recipients.map((item, itemIndex) => itemIndex === index ? { ...item, accountId: e.target.value } : item) })} placeholder="ChatWorkアカウントID" className="input-field" /><button type="button" onClick={() => setFormData({ ...formData, chatwork_recipients: formData.chatwork_recipients.filter((_, itemIndex) => itemIndex !== index) })} className="btn-secondary text-red-600">削除</button></div>)}<button type="button" onClick={() => setFormData({ ...formData, chatwork_recipients: [...formData.chatwork_recipients, { name: '', accountId: '' }] })} className="text-sm font-medium text-blue-600">+ 担当者を追加</button></div>
          <div><label className="block text-sm font-medium text-gray-700 mb-1">通知本文テンプレート</label><textarea value={formData.chatwork_message_template} onChange={(e) => setFormData({ ...formData, chatwork_message_template: e.target.value })} rows={12} className="input-field font-mono text-xs" /><p className="mt-1 text-xs text-gray-500">使用できる差し込み項目: {'{title}'}（記事タイトル）、{'{keyword}'}（キーワード）、{'{url}'}（レビューURL）、{'{recipients}'}（宛先To）、{'{input}'}（設定済みのタイトル・キーワード）、{'{expires_days}'}（有効日数）。ChatWork記法も使用できます。</p></div>
          <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={formData.chatwork_notify_on_review} onChange={(e) => setFormData({ ...formData, chatwork_notify_on_review: e.target.checked })} />プレビュー共有リンクを送る</label>
          {formData.chatwork_notify_on_review && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><label className="text-sm text-gray-700">共有権限<select value={formData.chatwork_review_permission} onChange={(e) => setFormData({ ...formData, chatwork_review_permission: e.target.value as 'view' | 'comment' | 'edit' })} className="input-field mt-1"><option value="view">確認のみ</option><option value="comment">コメント可</option><option value="edit">編集・投稿可</option></select></label><label className="text-sm text-gray-700">リンク有効日数（0は期限なし）<input type="number" min="0" max="365" value={formData.chatwork_review_expires_days} onChange={(e) => setFormData({ ...formData, chatwork_review_expires_days: Math.min(365, Math.max(0, Math.trunc(Number(e.target.value) || 0))) })} className="input-field mt-1" /></label></div>}
        </section>

          {/* ボタン */}
          <div className="flex justify-end space-x-3 pt-4 border-t border-gray-200">
            <button
              type="button"
              onClick={resetForm}
              className="btn-secondary"
            >
              リセット
            </button>
            <button
              type="submit"
              disabled={loading}
              className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? '保存中...' : editingSchedule ? 'スケジュールを更新' : 'スケジュールを作成'}
            </button>
          </div>
      </form>

      <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="text-lg font-semibold text-gray-900">実行状況・履歴</h3>
            <p className="text-sm text-gray-600 mt-1">
              今すぐ実行の途中経過と、失敗した時の原因を表示します
            </p>
          </div>
          {failedExecutionHistory.length > 0 && (
            <button
              type="button"
              onClick={handleDeleteSelectedFailedHistory}
              disabled={selectedFailedHistoryIds.length === 0 || isDeletingFailedHistory}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:border-gray-200 disabled:text-gray-400 disabled:hover:bg-white"
            >
              <Trash2 className="w-4 h-4" />
              {isDeletingFailedHistory
                ? '削除中'
                : selectedFailedHistoryIds.length > 0
                  ? `選択した${selectedFailedHistoryIds.length}件を削除`
                  : '選択して削除'}
            </button>
          )}
        </div>

        {notificationFailures.length > 0 && (
          <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800">
            <div className="font-semibold">ChatWork に届かなかった通知があります</div>
            <ul className="mt-2 space-y-2">
              {notificationFailures.map((history) => (
                <li key={history.id} className="break-words">
                  <div>
                    {history.executed_at ? new Date(history.executed_at).toLocaleString('ja-JP') : ''}{' '}
                    {history.article_title || history.keyword_used || 'タイトル未記録'}
                  </div>
                  {(history.cost_breakdown.notification_errors as string[]).map((message, index) => (
                    <div key={index} className="text-xs">・{message}</div>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        )}

        {visibleExecutionHistory.length === 0 ? (
          <div className="text-sm text-gray-500 py-4">進行中の実行や直近の失敗履歴はありません</div>
        ) : (
          <div className="space-y-3">
            {visibleExecutionHistory.map((history) => {
              const debug = getGenerationDebug(history);
              const headings = Array.isArray(debug?.headings) ? debug.headings : [];
              const isSelected = selectedFailedHistoryIds.includes(history.id);
              const isRunning = history.status === 'running';
              const isExecutionLockFailure = debug?.failure_stage === 'execution_lock' || debug?.current_stage === 'execution_lock';
              const runningMinutes = history.executed_at
                ? (Date.now() - new Date(history.executed_at).getTime()) / 60000
                : 0;
              // 新方式は別のジョブで進むため、12 分の制限をかけない
              const isStaleRunning = isRunning && debug?.current_stage !== 'handed_off_to_v2' && runningMinutes >= 12;
              return (
                <div
                  key={history.id}
                  className={`rounded-lg border p-4 ${
                    isStaleRunning
                      ? 'border-amber-300 bg-amber-50/60'
                      : isRunning
                      ? 'border-blue-200 bg-blue-50/40'
                      : isSelected ? 'border-red-400 bg-red-50' : 'border-red-200 bg-red-50/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 items-start gap-3">
                      {isRunning ? (
                        <div className="mt-1 h-4 w-4 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
                      ) : (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleFailedHistorySelection(history.id)}
                          className="mt-1 h-4 w-4 rounded border-red-300 text-red-600 focus:ring-red-500"
                          aria-label="削除する失敗履歴を選択"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <AlertCircle className={`w-4 h-4 flex-shrink-0 ${isStaleRunning ? 'text-amber-600' : isRunning ? 'text-blue-600' : 'text-red-600'}`} />
                          <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                            isStaleRunning
                              ? 'bg-amber-100 text-amber-700'
                              : isRunning
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-red-100 text-red-700'
                          }`}>
                            {isStaleRunning ? '停止の可能性' : isRunning ? '実行中' : '失敗'}
                          </span>
                          <span className="text-xs text-gray-500">
                            {history.executed_at ? new Date(history.executed_at).toLocaleString('ja-JP') : ''}
                          </span>
                        </div>
                        <div className="mt-2 font-semibold text-gray-900 break-words">
                          {history.article_title || history.keyword_used || 'タイトル未記録'}
                        </div>
                        <div className="mt-1 text-sm text-gray-600">
                          {history.wordpress_configs?.name || 'WordPress未設定'} / {history.keyword_used || 'キーワード未記録'}
                        </div>
                      </div>
                    </div>
                    {history.wordpress_post_id && (
                      <span className="text-xs font-mono text-gray-500 bg-white border border-gray-200 rounded px-2 py-1">
                        WP ID: {history.wordpress_post_id}
                      </span>
                    )}
                  </div>

                  <div className={`mt-3 rounded-md border bg-white px-3 py-2 text-sm ${
                    isStaleRunning
                      ? 'border-amber-200 text-amber-800'
                      : isRunning
                      ? 'border-blue-200 text-blue-800'
                      : 'border-red-200 text-red-800'
                  }`}>
                    {isStaleRunning
                      ? '12分以上進捗が更新されていません。AI応答待ち、Edge Functionのタイムアウト、または外部API停止の可能性があります。もう一度「今すぐ実行」を押すと古い実行は失敗扱いに更新されます。'
                      : isRunning
                      ? (debug?.progress_message || '処理中です')
                      : summarizeExecutionError(history.error_message)}
                  </div>

                  {!isRunning && history.schedule_id && (isExecutionLockFailure || history.keyword_used) && (
                    <div className="mt-3 flex justify-end gap-2">
                      {isExecutionLockFailure && (
                        <button
                          type="button"
                          onClick={() => void handleClearExecutionState(history.schedule_id!)}
                          className="inline-flex items-center justify-center rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100"
                        >
                          ロックを解除
                        </button>
                      )}
                      {history.keyword_used && (
                        <button
                          type="button"
                          onClick={() => void handleRetryFailedExecution(history)}
                          disabled={retryingHistoryIds.includes(history.id)}
                          className="inline-flex items-center justify-center gap-1 rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          {retryingHistoryIds.includes(history.id) ? '開始中...' : 'この記事を再生成'}
                        </button>
                      )}
                    </div>
                  )}

                  {isRunning && (
                    <div className="mt-3">
                      <div className="h-2 rounded-full bg-blue-100 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-blue-600 transition-all"
                          style={{ width: `${Math.max(5, Math.min(100, Number(debug?.progress_percent || 5)))}%` }}
                        />
                      </div>
                      <div className="mt-1 text-xs text-blue-700">
                        {debug?.current_stage || 'running'} / {debug?.progress_percent || 0}%
                      </div>
                    </div>
                  )}

                  {debug && (
                    <div className="mt-3 grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
                      <div className="rounded-md bg-white border border-gray-200 px-3 py-2">
                        <div className="text-gray-500">目標/実文字数</div>
                        <div className="font-semibold text-gray-900">
                          {debug.target_word_count || '-'} / {debug.generated_chars || '-'}
                        </div>
                      </div>
                      <div className="rounded-md bg-white border border-gray-200 px-3 py-2">
                        <div className="text-gray-500">H2 / H3</div>
                        <div className="font-semibold text-gray-900">
                          {debug.h2_count ?? '-'} / {debug.h3_count ?? '-'}
                        </div>
                      </div>
                      <div className="rounded-md bg-white border border-gray-200 px-3 py-2 md:col-span-2">
                        <div className="text-gray-500">見出しサンプル</div>
                        <div className="font-medium text-gray-900 truncate">
                          {headings.length > 0
                            ? headings.slice(0, 4).map((item: any) => item.title).join(' / ')
                            : debug.failure_stage || '診断情報なし'}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 登録済みスケジュール一覧 */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-gray-900">登録済みスケジュール</h3>
          <span className="text-sm text-gray-500">全 {schedules.length} 件</span>
        </div>

        {
          loading && schedules.length === 0 ? (
            <div className="text-center py-8 text-gray-500">読み込み中...</div>
          ) : schedules.length === 0 ? (
            <div className="text-center py-8">
              <Calendar className="w-16 h-16 text-gray-400 mx-auto mb-4" />
              <p className="text-gray-500 mb-2">登録済みのスケジュールがありません</p>
              <p className="text-sm text-gray-400">上のフォームからスケジュールを作成してください</p>
            </div>
          ) : (
            <div className="space-y-3">
              {sortedSchedules.map((schedule, index) => {
                const keywordsList = schedule.keyword ? schedule.keyword.split(',').map(k => k.trim()).filter(k => k) : [];
                const usedList = schedule.id ? (usedKeywordsMap[schedule.id] || []) : [];
                const promptSetName = getPromptSetName(schedule.prompt_set_id);
                const listKey = schedule.id || `index-${index}`;
                const keywordsOpen = !!openTargetLists[`${listKey}:keywords`];
                const titlesOpen = !!openTargetLists[`${listKey}:titles`];
                const nextRunAt = schedule.status ? getNextExecutionDate(schedule) : null;
                const showActiveHeader = schedule.status && index === 0;
                const showInactiveHeader = !schedule.status && index === activeSchedules.length;
                const stock = getScheduleStock(schedule);
                const isExhausted = Boolean(stock && stock.remaining === 0);
                const isRunningLow = Boolean(stock && stock.remaining > 0 && stock.remaining <= 3);

                return (
                  <React.Fragment key={schedule.id}>
                    {showActiveHeader && (
                      <div className="flex items-center justify-between pt-1">
                        <h4 className="text-sm font-semibold text-gray-900">有効なスケジュール</h4>
                        <span className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-1 rounded">
                          {activeSchedules.length}件
                        </span>
                      </div>
                    )}
                    {showInactiveHeader && (
                      <div className={`${activeSchedules.length > 0 ? 'pt-5 mt-2 border-t border-gray-200' : 'pt-1'} flex items-center justify-between`}>
                        <h4 className="text-sm font-semibold text-gray-700">停止中のスケジュール</h4>
                        <span className="text-xs text-gray-600 bg-gray-50 border border-gray-200 px-2 py-1 rounded">
                          {inactiveSchedules.length}件
                        </span>
                      </div>
                    )}
                  <div
                    className={`border rounded-xl p-6 shadow-md transition-all ${schedule.status ? 'bg-white border-emerald-300 ring-1 ring-emerald-100 hover:shadow-lg' : 'bg-gray-50 border-gray-200'
                      }`}
                  >
                    {/* Row 1: Time & Actions */}
                    <div className="flex items-center justify-between mb-4">
                      {/* Time Block */}
                      <div className="flex items-center space-x-4 min-w-[200px] flex-shrink-0">
                        <div className={`p-3 rounded-xl shadow-sm ${schedule.status ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-400'}`}>
                          <Clock className="w-6 h-6" />
                        </div>
                        <div>
                          <div className="flex items-baseline gap-2">
                            <span className="text-2xl font-bold text-gray-900 tracking-tight leading-none">
                              {schedule.post_time}
                            </span>
                            <span className="text-xs font-semibold text-gray-500">
                              /{schedule.frequency}
                              {schedule.frequency === '毎週' && getWeekdayLabel(schedule.weekly_day)
                                ? `（${getWeekdayLabel(schedule.weekly_day)}）`
                                : ''}
                              {schedule.frequency === '毎月' && schedule.monthly_days?.length
                                ? `（${schedule.monthly_days.join('日・')}日）`
                                : ''}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 mt-1">
                            <span
                              className={`px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded border ${schedule.status
                                ? 'bg-green-50 text-green-700 border-green-200'
                                : 'bg-gray-50 text-gray-500 border-gray-200'
                                }`}
                            >
                              {schedule.status ? '稼働中' : '停止中'}
                            </span>
                            <span className="text-xs text-gray-400">
                              {schedule.post_status === 'publish' ? '公開' : '下書き'}
                            </span>
                          </div>
                          {/* Last Execution Time */}
                          {schedule.id && lastExecutionMap[schedule.id] && (
                            <div className="mt-1 flex items-center text-[10px] text-gray-400">
                              <span className="font-bold mr-1">前回:</span>
                              <span>{new Date(lastExecutionMap[schedule.id]!).toLocaleString('ja-JP', {
                                month: 'numeric',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              })}</span>
                            </div>
                          )}
                          {schedule.status && (
                            <div className="mt-0.5 flex items-center text-[10px] text-blue-600">
                              <span className="font-bold mr-1">次回:</span>
                              <span>
                                {nextRunAt
                                  ? nextRunAt.toLocaleString('ja-JP', {
                                    month: 'numeric',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit'
                                  })
                                  : '予定なし'}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Action Buttons */}
                      <div className="flex items-center space-x-1">
                        <button
                          onClick={() => handleToggleStatus(schedule)}
                          className={`p-2 rounded-lg transition-colors border ${schedule.status
                            ? 'text-green-600 border-green-200 hover:bg-green-50'
                            : 'text-gray-400 border-gray-200 hover:bg-gray-100'
                            }`}
                          title={schedule.status ? '無効にする' : '有効にする'}
                        >
                          <Power className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleRunNow(schedule.id!)}
                          disabled={loading}
                          className="p-2 text-blue-600 border border-blue-200 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-50"
                          title="今すぐ実行"
                        >
                          <Play className="w-4 h-4 fill-current" />
                        </button>
                        <button
                          onClick={() => handleEdit(schedule)}
                          className="p-2 text-gray-500 border border-gray-200 hover:text-blue-600 hover:bg-blue-50 hover:border-blue-200 rounded-lg transition-colors"
                          title="編集"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(schedule.id!)}
                          className="p-2 text-gray-400 border border-gray-200 hover:text-red-600 hover:bg-red-50 hover:border-red-200 rounded-lg transition-colors"
                          title="削除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {stock && (isExhausted || isRunningLow) && (
                      <div
                        className={`mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${isExhausted
                          ? 'border-amber-300 bg-amber-50 text-amber-800'
                          : 'border-sky-200 bg-sky-50 text-sky-800'
                          }`}
                      >
                        <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                        <span>
                          {isExhausted
                            ? `${stock.kind}をすべて使い切りました。${schedule.status ? '次回の実行時に自動で停止します。' : '自動停止中です。'}${stock.kind}を追加するか消化済みを解除してから有効にしてください。`
                            : `未使用の${stock.kind}は残り ${stock.remaining} 件です。なくなると予約投稿は自動で停止します。`}
                        </span>
                      </div>
                    )}

                    {/* Row 2: Target Site & AI Model (2 lines) */}
                    <div className="space-y-3 pt-3 border-t border-gray-100">
                      {/* Target Site */}
                      <div className="flex items-center space-x-3">
                        <div className="w-8 h-8 rounded-full bg-white border border-gray-100 flex items-center justify-center shadow-sm flex-shrink-0">
                          <Globe className="w-4 h-4 text-blue-500" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wider mb-0.5">投稿先サイト</div>
                          <div className="text-sm font-bold text-gray-900 leading-tight whitespace-nowrap overflow-hidden text-ellipsis" title={getWordPressName(schedule.wp_config_id)}>
                            {getWordPressName(schedule.wp_config_id)}
                          </div>
                        </div>
                      </div>

                      {/* AI Model */}
                      <div className="flex items-center space-x-3">
                        <div className="w-8 h-8 rounded-full bg-white border border-gray-100 flex items-center justify-center shadow-sm flex-shrink-0">
                          <Tag className="w-4 h-4 text-purple-500" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[10px] text-gray-400 font-bold uppercase tracking-wider mb-0.5">AIモデル</div>
                          <div
                            className="text-sm font-bold text-gray-900 leading-tight whitespace-nowrap truncate"
                            title={getScheduleAIName(schedule)}
                          >
                            {getScheduleAIName(schedule)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Additional Info Block (Moved to bottom) */}
                    <div className="mb-4 pt-4 border-t border-gray-100 flex flex-wrap gap-6">
                        {schedule.start_date && (
                          <div className="flex items-center space-x-2 text-sm">
                            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">開始日:</span>
                            <span className="font-semibold text-gray-700 bg-gray-50 px-2 py-0.5 rounded border border-gray-100">{schedule.start_date}</span>
                          </div>
                        )}
                        {schedule.chatwork_room_id && (
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">ChatWork通知先:</span>
                            <span className="font-mono text-xs bg-sky-50 text-sky-700 px-2 py-0.5 rounded border border-sky-100">{schedule.chatwork_room_name || `ルーム ${schedule.chatwork_room_id}`}</span>
                            {schedule.chatwork_room_name && <span className="text-[10px] text-gray-400">ID: {schedule.chatwork_room_id}</span>}
                            {schedule.chatwork_notify_on_review !== false && (
                              <span className="text-xs bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded border border-emerald-100">レビュー通知ON</span>
                            )}
                            {(schedule.chatwork_recipients || []).filter((recipient) => recipient.name || recipient.accountId).map((recipient, recipientIndex) => (
                              <span key={`${recipient.accountId}-${recipientIndex}`} className="text-xs bg-gray-50 text-gray-700 px-2 py-0.5 rounded border border-gray-200">
                                {recipient.name || recipient.accountId}
                              </span>
                            ))}
                          </div>
                        )}
                        {promptSetName && (
                          <div className="flex items-center space-x-2 text-sm">
                            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">プロンプト:</span>
                            <div className="flex items-center space-x-1 text-xs text-purple-700 bg-purple-50 px-2 py-0.5 rounded border border-purple-100">
                              <MessageSquare className="w-3 h-3" />
                              <span className="font-medium">{promptSetName}</span>
                            </div>
                          </div>
                        )}

                        {/* Tone & Word Count Badge */}
                        <div className="flex items-center space-x-2 text-sm">
                          <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">文体:</span>
                          <span className="font-mono text-xs bg-gray-50 text-gray-600 px-2 py-0.5 rounded border border-gray-200">
                            {formatSharedTone(schedule.writing_tone)}
                          </span>
                          <span className="font-mono text-xs bg-gray-50 text-gray-600 px-2 py-0.5 rounded border border-gray-200">
                            {schedule.length_mode === 'auto'
                              ? '文字数おまかせ'
                              : `${Math.min(schedule.target_word_count || 3000, 3000)}文字`}
                          </span>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <button
                          type="button"
                          onClick={() => toggleTargetList(`${listKey}:keywords`)}
                          className="text-sm font-bold text-gray-700 flex items-center hover:text-blue-600"
                          aria-expanded={keywordsOpen}
                        >
                          {keywordsOpen ? <ChevronDown className="w-4 h-4 mr-1 text-gray-400" /> : <ChevronRight className="w-4 h-4 mr-1 text-gray-400" />}
                          <Tag className="w-4 h-4 mr-2 text-blue-500" />
                          ターゲットキーワード ({keywordsList.length})
                        </button>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-gray-500">
                            {usedList.length} / {keywordsList.length} 消化済み
                          </span>
                          {schedule.id && usedList.length > 0 && (
                            <button
                              type="button"
                              onClick={() => void handleResetUsedKeywords(schedule.id!, keywordsList)}
                              className="text-xs px-2 py-1 rounded border border-amber-200 text-amber-700 bg-amber-50 hover:bg-amber-100 transition-colors"
                              title="キーワード消化を一括解除"
                            >
                              解除
                            </button>
                          )}
                        </div>
                      </div>
                      {keywordsOpen && (
                      <div className="flex flex-wrap gap-2">
                        {keywordsList.map((k, i) => {
                          const isUsed = usedList.includes(k);
                          return (
                            <button
                              type="button"
                              key={i}
                              onClick={() => {
                                if (isUsed && schedule.id) {
                                  void handleRestoreKeyword(schedule.id, k);
                                }
                              }}
                              className={`
                            px-2.5 py-1 rounded text-xs font-medium transition-colors border select-none
                            ${isUsed
                                  ? 'bg-gray-100 text-gray-400 border-gray-200 decoration-gray-400 line-through cursor-pointer hover:bg-amber-50 hover:text-amber-700 hover:border-amber-200'
                                  : 'bg-white text-gray-700 border-blue-200 shadow-sm hover:border-blue-400 hover:text-blue-600'
                                }
                          `}
                              title={isUsed ? 'クリックで未使用に戻す' : '未作成'}
                            >
                              {k}
                            </button>
                          );
                        })}
                        {keywordsList.length === 0 && (
                          <span className="text-sm text-gray-400 italic">キーワードが設定されていません</span>
                        )}
                      </div>
                      )}
                    </div>
                    {/* Target Titles (Only if Title Set is selected) */}
                    {(schedule.title_set_id || (schedule as any).title_set_id) && (() => {
                      const titleSetId = schedule.title_set_id || (schedule as any).title_set_id;
                      const titleSet = titleSets.find(s => s.id === titleSetId);
                      const usedTitles = schedule.id ? (usedTitlesMap[schedule.id] || []) : [];

                      if (!titleSet) return null;

                      return (
                        <div className="mt-4 pt-4 border-t border-gray-100">
                          <div className="flex items-center justify-between mb-2">
                            <button
                              type="button"
                              onClick={() => toggleTargetList(`${listKey}:titles`)}
                              className="text-sm font-bold text-gray-700 flex items-center hover:text-purple-600"
                              aria-expanded={titlesOpen}
                            >
                              {titlesOpen ? <ChevronDown className="w-4 h-4 mr-1 text-gray-400" /> : <ChevronRight className="w-4 h-4 mr-1 text-gray-400" />}
                              <MessageSquare className="w-4 h-4 mr-2 text-purple-500" />
                              ターゲットタイトル ({titleSet.titles.length})
                            </button>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-gray-500">
                                {usedTitles.length} / {titleSet.titles.length} 消化済み
                              </span>
                              {schedule.id && usedTitles.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void handleResetUsedTitles(schedule.id!, titleSet.titles)}
                                  className="text-xs px-2 py-1 rounded border border-amber-200 text-amber-700 bg-amber-50 hover:bg-amber-100 transition-colors"
                                  title="タイトル消化を一括解除"
                                >
                                  解除
                                </button>
                              )}
                            </div>
                          </div>
                          {titlesOpen && (
                          <div className="flex flex-col gap-1">
                            {titleSet.titles.map((title, i) => {
                              const isUsed = usedTitles.includes(title);
                              return (
                                <button
                                  type="button"
                                  key={i}
                                  onClick={() => {
                                    if (!schedule.id) return;
                                    if (isUsed) {
                                      void handleRestoreTitle(schedule.id, title);
                                    } else {
                                      void handleMarkTitleUsed(schedule.id, title);
                                    }
                                  }}
                                  className={`
                                    text-left text-xs px-2 py-1 rounded border transition-colors select-none
                                    ${isUsed
                                      ? 'bg-gray-50 text-gray-400 border-gray-100 line-through decoration-gray-400 cursor-pointer hover:bg-amber-50 hover:text-amber-700 hover:border-amber-200'
                                      : 'bg-purple-50 text-purple-800 border-purple-100 hover:bg-purple-100'
                                    }
                                  `}
                                  title={isUsed ? 'クリックで未使用に戻す' : 'クリックで使用済みにする'}
                                >
                                  {title}
                                </button>
                              );
                            })}
                          </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                  </React.Fragment>
                );
              })}
            </div>
          )
        }
      </div>

      <PromptSetManager
        isOpen={isPromptManagerOpen}
        onClose={() => setIsPromptManagerOpen(false)}
        onSelect={(ps) => setFormData(prev => ({ ...prev, prompt_set_id: ps.id }))}
      />
    </div>
  );
};
