/** 兼容已粘贴的 ReUI Timeline：只适配纯文字 children，不改变官方组件或作者源码。 */
import { createContext, useContext, useId, type ComponentProps, type ReactNode } from 'react';
import * as Timeline from '@/components/reui/timeline';
import { EditableText } from './ModuleEditableText';

const TimelineId = createContext('');
const Step = createContext<number | undefined>(undefined);
function EditableTimeline(props: ComponentProps<typeof Timeline.Timeline>) {
  const id = useId();
  return <TimelineId.Provider value={props.id ?? id}><Timeline.Timeline {...props} /></TimelineId.Provider>;
}
function EditableItem(props: ComponentProps<typeof Timeline.TimelineItem>) {
  return <Step.Provider value={props.step}><Timeline.TimelineItem {...props} /></Step.Provider>;
}
function Text({ field, children }: { field: string; children: ReactNode }) {
  const timeline = useContext(TimelineId);
  const step = useContext(Step);
  if (!timeline || step === undefined || typeof children !== 'string') return children;
  return <EditableText id={`timeline:${timeline}:${step}:${field}`}>{children}</EditableText>;
}
function EditableDate({ children, ...props }: ComponentProps<typeof Timeline.TimelineDate>) {
  return <Timeline.TimelineDate {...props} style={{ height: 'auto', ...props.style }}><Text field="date">{children}</Text></Timeline.TimelineDate>;
}
function EditableTitle({ children, ...props }: ComponentProps<typeof Timeline.TimelineTitle>) {
  return <Timeline.TimelineTitle {...props}><Text field="title">{children}</Text></Timeline.TimelineTitle>;
}
function EditableContent({ children, ...props }: ComponentProps<typeof Timeline.TimelineContent>) {
  return <Timeline.TimelineContent {...props}><Text field="content">{children}</Text></Timeline.TimelineContent>;
}
export const editableTimeline = {
  ...Timeline,
  Timeline: EditableTimeline,
  TimelineItem: EditableItem,
  TimelineDate: EditableDate,
  TimelineTitle: EditableTitle,
  TimelineContent: EditableContent,
};
