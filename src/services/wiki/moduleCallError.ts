/** 模块调 app 动作被拒或失败时给模块看的原因（一句给人看的短句，模块可以原样展示）。单独一个文件，免得动作文件之间互相 import */
export class ModuleCallError extends Error {}
