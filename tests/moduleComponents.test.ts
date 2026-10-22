// @vitest-environment node
/**
 * 新收进模块运行时的组件：每个给一段最小模块范例，过得了 MCP 写入前的编译检查；
 * 图表属于按需运行时，import 到才加载。
 */
import { describe, expect, it } from 'vitest';
import { MODULE_ALLOWED_IMPORTS, moduleRuntimesFor } from '@reading/core/wikiModuleSpec';
import { checkModuleSource, moduleImportPaths } from '@reading/core/tools/moduleCheck';

const EXAMPLES: Record<string, string> = {
  chart: `import { Bar, BarChart, CartesianGrid, XAxis } from 'recharts';
import { ChartContainer, ChartTooltip, ChartTooltipContent, ChartLegend, ChartLegendContent, type ChartConfig } from '@/components/ui/chart';

const data = [{ month: '一月', read: 12 }, { month: '二月', read: 18 }];
const config = { read: { label: '阅读', color: 'var(--primary)' } } satisfies ChartConfig;

export default function ReadingChart() {
  return (
    <ChartContainer config={config} className="h-48 w-full">
      <BarChart data={data}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="month" />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="read" fill="var(--color-read)" radius={4} />
      </BarChart>
    </ChartContainer>
  );
}`,
  table: `import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EditableText } from '@/components/ui/editable-text';

export default function Books() {
  return (
    <Table>
      <TableCaption><EditableText id="caption">书单</EditableText></TableCaption>
      <TableHeader><TableRow><TableHead>书名</TableHead><TableHead>进度</TableHead></TableRow></TableHeader>
      <TableBody><TableRow><TableCell><EditableText id="b1">深度工作</EditableText></TableCell><TableCell>60%</TableCell></TableRow></TableBody>
    </Table>
  );
}`,
  tabs: `import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function Views() {
  return (
    <Tabs defaultValue="a">
      <TabsList><TabsTrigger value="a">概念</TabsTrigger><TabsTrigger value="b">例子</TabsTrigger></TabsList>
      <TabsContent value="a">定义</TabsContent>
      <TabsContent value="b">示例</TabsContent>
    </Tabs>
  );
}`,
  accordion: `import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';

export default function Faq() {
  return (
    <Accordion>
      <AccordionItem value="q1">
        <AccordionTrigger>为什么？</AccordionTrigger>
        <AccordionContent>因为。</AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}`,
  toggle: `import { Toggle } from '@/components/ui/toggle';
import { Bold } from 'lucide-react';

export default function Bolder() {
  return <Toggle variant="outline" aria-label="加粗"><Bold /></Toggle>;
}`,
  'toggle-group': `import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useModuleState } from '@/lib/module-state';

export default function Level() {
  const [state, setState] = useModuleState({ level: ['easy'] as string[] });
  return (
    <ToggleGroup value={state.level} onValueChange={level => setState({ level })}>
      <ToggleGroupItem value="easy">易</ToggleGroupItem>
      <ToggleGroupItem value="hard">难</ToggleGroupItem>
    </ToggleGroup>
  );
}`,
  alert: `import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Info } from 'lucide-react';

export default function Note() {
  return (
    <Alert>
      <Info />
      <AlertTitle>注意</AlertTitle>
      <AlertDescription>这一段是作者的推测。</AlertDescription>
    </Alert>
  );
}`,
  stepper: `import { Stepper, StepperIndicator, StepperItem, StepperNav, StepperSeparator, StepperTitle, StepperTrigger } from '@/components/reui/stepper';

const steps = [{ step: 1, title: '读' }, { step: 2, title: '想' }, { step: 3, title: '写' }];

export default function Flow() {
  return (
    <Stepper defaultValue={2}>
      <StepperNav>
        {steps.map(item => (
          <StepperItem key={item.step} step={item.step}>
            <StepperTrigger>
              <StepperIndicator>{item.step}</StepperIndicator>
              <StepperTitle>{item.title}</StepperTitle>
            </StepperTrigger>
            {item.step < steps.length && <StepperSeparator />}
          </StepperItem>
        ))}
      </StepperNav>
    </Stepper>
  );
}`,
};

describe('新组件进模块运行时', () => {
  it.each(Object.entries(EXAMPLES))('%s 范例过写入前的编译检查', async (_name, code) => {
    expect(await checkModuleSource('react', code)).toEqual([]);
  });

  it('范例用到的路径都在白名单里', async () => {
    for (const code of Object.values(EXAMPLES)) {
      for (const path of await moduleImportPaths(code)) expect(MODULE_ALLOWED_IMPORTS).toContain(path);
    }
  });

  it('只有 import 图表的模块需要按需运行时 chart', async () => {
    expect(moduleRuntimesFor(await moduleImportPaths(EXAMPLES.chart))).toEqual(['chart']);
    for (const [name, code] of Object.entries(EXAMPLES)) {
      if (name !== 'chart') expect(moduleRuntimesFor(await moduleImportPaths(code))).toEqual([]);
    }
    expect(moduleRuntimesFor(['@/components/ui/chart'])).toEqual(['chart']);
    expect(moduleRuntimesFor(['react', 'lucide-react'])).toEqual([]);
  });
});
