import { Button, Input, Tabs } from "antd";

const { TextArea } = Input;

interface HistoryContentTabsProps {
  activeTab: string;
  onTabChange: (key: string) => void;
  text: string;
  onTextChange: (value: string) => void;
  lyrics: string;
  onLyricsChange: (value: string) => void;
  hasLyrics: boolean;
  subtitle: string;
  onSubtitleChange: (value: string) => void;
  hasSubtitle: boolean;
  saving: boolean;
  onSaveText: () => void | Promise<void>;
  onSaveLyrics: () => void | Promise<void>;
  onSaveSubtitle: () => void | Promise<void>;
}

/** 历史详情的三个页签：识别文本、歌词文件、字幕文件。 */
export function HistoryContentTabs(props: HistoryContentTabsProps) {
  const {
    activeTab,
    onTabChange,
    text,
    onTextChange,
    lyrics,
    onLyricsChange,
    hasLyrics,
    subtitle,
    onSubtitleChange,
    hasSubtitle,
    saving,
    onSaveText,
    onSaveLyrics,
    onSaveSubtitle,
  } = props;

  const header = (title: string, onSave: () => void | Promise<void>) => (
    <div className="flex justify-between items-center mb-2">
      <div className="font-medium">{title}</div>
      <Button type="primary" size="small" loading={saving} onClick={() => void onSave()}>
        保存
      </Button>
    </div>
  );

  const emptyTip = (tip: string) => (
    <div className="text-center py-8 text-gray-400">{tip}</div>
  );

  return (
    <Tabs
      activeKey={activeTab}
      onChange={onTabChange}
      items={[
        {
          key: "result",
          label: "识别结果",
          children: (
            <div>
              {header("识别文本", onSaveText)}
              <TextArea
                value={text}
                onChange={(e) => onTextChange(e.target.value)}
                rows={10}
                className="font-mono"
              />
            </div>
          ),
        },
        {
          key: "lyrics",
          label: "歌词",
          children: (
            <div>
              {hasLyrics ? (
                <div>
                  {header("歌词文件 (LRC)", onSaveLyrics)}
                  <TextArea
                    value={lyrics}
                    onChange={(e) => onLyricsChange(e.target.value)}
                    rows={15}
                    className="font-mono"
                  />
                </div>
              ) : (
                emptyTip("该记录没有歌词文件")
              )}
            </div>
          ),
        },
        {
          key: "subtitle",
          label: "字幕",
          children: (
            <div>
              {hasSubtitle ? (
                <div>
                  {header("字幕文件 (SRT)", onSaveSubtitle)}
                  <TextArea
                    value={subtitle}
                    onChange={(e) => onSubtitleChange(e.target.value)}
                    rows={15}
                    className="font-mono"
                  />
                </div>
              ) : (
                emptyTip("该记录没有字幕文件")
              )}
            </div>
          ),
        },
      ]}
    />
  );
}
