import {
  Command,
  MenuItem,
  Panel,
  Plugin,
  Style,
  type PanelTab,
} from "@opencode/plugin/gui"
import { HistoryPanel } from "./gui/HistoryPanel"
import css from "./gui/styles.css?inline"

function openHistory(ctx: any) {
  const session = ctx.sessions.current()
  if (!session) return
  const key = `${ctx.id}:history`
  ctx.layout.open(key, session)
  if (!ctx.layout.side.opened(session)) ctx.layout.side.toggle(session)
}

export default Plugin.define({
  i18n: {
    en: {
      "panel.title": "Fallback history",
      "panel.description": "Automatic model switches and continuation sessions",
      "command.open": "Open fallback history",
      "command.open.description": "See when auto-model-fallback saved this session",
      "command.group": "Auto model fallback",
      "menu.open": "Fallback history",
      "menu.description": "Switches, continuations and failures",
      "range.24h": "24h",
      "range.7d": "7d",
      "range.30d": "30d",
      "range.all": "All",
      "filter.all": "All",
      "filter.usage": "Quota",
      "filter.context": "Context",
      "filter.auth": "Auth",
      "filter.other": "Other",
      "filter.search": "Search model or session",
      "filter.simulated": "Show simulated",
      "stat.switches": "Switches",
      "stat.sessions": "Sessions saved",
      "stat.failures": "Failed",
      "stat.top": "Top receiver",
      "stat.top.empty": "None yet",
      "chart.title": "Activity",
      "event.switch": "Switch",
      "event.continuation": "New session",
      "event.manual": "Manual",
      "event.failure": "Failed",
      "reason.hourly-cap": "Hourly cap reached",
      "reason.no-candidate": "No model available",
      "reason.continuation-failed": "Could not create session",
      "reason.switch-error": "Could not switch",
      "empty.title": "No fallback yet",
      "empty.body": "Nothing happened in this range. The plugin writes a line here on every real switch, continuation or failure.",
      "filter.none": "No events match these filters.",
      "loading": "Loading…",
      "error.title": "Could not read the history",
      "action.retry": "Retry",
      "action.refresh": "Refresh history",
      "meta.updated": "Updated",
      "meta.auto": "Auto 15s",
      "meta.simulated": "simulated",
      "meta.unknown": "unknown",
      "flow.newSession": "new session",
      "flow.notSwitched": "no switch",
    },
    vi: {
      "panel.title": "Lịch sử fallback",
      "panel.description": "Các lần tự chuyển model và tạo session tiếp theo",
      "command.open": "Mở lịch sử fallback",
      "command.open.description": "Xem auto-model-fallback đã cứu session lúc nào",
      "command.group": "Auto model fallback",
      "menu.open": "Lịch sử fallback",
      "menu.description": "Chuyển model, session mới và lỗi",
      "range.24h": "24 giờ",
      "range.7d": "7 ngày",
      "range.30d": "30 ngày",
      "range.all": "Tất cả",
      "filter.all": "Tất cả",
      "filter.usage": "Hết quota",
      "filter.context": "Đầy context",
      "filter.auth": "Lỗi xác thực",
      "filter.other": "Khác",
      "filter.search": "Tìm model hoặc session",
      "filter.simulated": "Hiện dữ liệu mô phỏng",
      "stat.switches": "Lần chuyển",
      "stat.sessions": "Session được cứu",
      "stat.failures": "Thất bại",
      "stat.top": "Model nhận nhiều nhất",
      "stat.top.empty": "Chưa có",
      "chart.title": "Hoạt động",
      "event.switch": "Chuyển model",
      "event.continuation": "Session mới",
      "event.manual": "Thủ công",
      "event.failure": "Thất bại",
      "reason.hourly-cap": "Vượt giới hạn/giờ",
      "reason.no-candidate": "Không có model thay",
      "reason.continuation-failed": "Tạo session lỗi",
      "reason.switch-error": "Lỗi khi chuyển",
      "empty.title": "Chưa có fallback",
      "empty.body": "Không có sự kiện nào trong khoảng này. Plugin ghi lại mỗi lần chuyển model, tạo session mới hoặc thất bại thật.",
      "filter.none": "Không có sự kiện khớp bộ lọc.",
      "loading": "Đang tải…",
      "error.title": "Không đọc được lịch sử",
      "action.retry": "Thử lại",
      "action.refresh": "Làm mới lịch sử",
      "meta.updated": "Cập nhật",
      "meta.auto": "Tự động 15 giây",
      "meta.simulated": "mô phỏng",
      "meta.unknown": "không rõ",
      "flow.newSession": "session mới",
      "flow.notSwitched": "không chuyển được",
    },
  },
  setup(ctx) {
    ctx.add(Style, css)

    const tab: PanelTab = {
      id: "history",
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
      fallback: true,
    }

    ctx.add(Panel, {
      id: "history",
      region: "side",
      width: 460,
      mobile: {
        get title() {
          return ctx.t("panel.title")
        },
        order: 55,
        kind: "menu",
        icon: "clock",
      },
      list: (input) => (input.open.includes("history") ? [tab] : []),
      render: () => <HistoryPanel />,
    })

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "history",
        title: ctx.t("menu.open"),
        description: ctx.t("menu.description"),
        icon: "clock",
        opened: !!session && ctx.layout.state(`${ctx.id}:history`, session) !== "closed",
        run: () => openHistory(ctx),
      }
    })

    ctx.add(
      Command,
      (): Command => ({
        id: "open-history",
        title: ctx.t("command.open"),
        description: ctx.t("command.open.description"),
        keywords: "fallback history lịch sử model quota session",
        group: ctx.t("command.group"),
        section: "session",
        enabled: !!ctx.sessions.current(),
        run: () => openHistory(ctx),
      }),
    )
  },
})
