/**
 * AgentSettingsSection.tsx — 设置弹窗里的「助手」一节：写代码与执行命令开关（默认关，点了立即生效，不走弹窗的保存）。
 * 开关改了，下一次发话时助手会按新设置重开会话（见 agentStore.ensureSession）。
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Switch } from '@/components/ui/switch';
import { getAgentAllowBash, saveAgentAllowBash } from '@/services/agentService';

export function AgentSettingsSection() {
  const { t } = useTranslation('agent');
  const [on, setOn] = useState(false);
  useEffect(() => { void getAgentAllowBash().then(setOn); }, []);
  return (
    <div>
      <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('settingsTitle')}</p>
      <label className="flex items-start justify-between gap-4">
        <span className="space-y-1">
          <span className="block text-[12px]">{t('allowBash')}</span>
          <span className="block text-[11px] text-muted-foreground leading-relaxed">{t('allowBashDesc')}</span>
        </span>
        <Switch
          checked={on}
          onCheckedChange={checked => {
            setOn(checked);
            void saveAgentAllowBash(checked);
          }}
        />
      </label>
    </div>
  );
}
