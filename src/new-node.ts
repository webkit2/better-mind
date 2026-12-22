import { t } from "./i18n";

/** 新建空节点预填的文字：中心主题的直接子节点（depth=1）叫「新主题」，更深层叫「新节点」 */
export function defaultNewNodeText(depth: number): string {
  return depth === 1 ? t("canvas.newTopicName") : t("canvas.newNodeName");
}
