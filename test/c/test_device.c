/**
 * Device-side tests for the OpenUI LVGL renderer: protocol validation, limits,
 * tree operations, identity and focus preservation, the edit/value conflict
 * rule, event coalescing, re-entrancy, and memory returning to baseline.
 *
 * Runs headless against the real LVGL 9.2 build. `make test-c`, or under
 * AddressSanitizer + UBSan with `make asan`.
 */
#include "openui_lvgl.h"
#include "oui_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures, checks;
#define CHECK(cond, ...)                                                                           \
    do {                                                                                           \
        checks++;                                                                                  \
        if(!(cond)) {                                                                              \
            failures++;                                                                            \
            fprintf(stderr, "FAIL %s:%d: %s: ", __FILE__, __LINE__, #cond);                        \
            fprintf(stderr, __VA_ARGS__);                                                          \
            fputc('\n', stderr);                                                                   \
        }                                                                                          \
    } while(0)

/* ---- captured output ---- */
static char sent[64][512];
static int nsent;
static oui_ui_t *ui;
static oui_ui_t *reenter_target;
static int host_events, host_remote;

static void send_cb(const char *line, size_t len, void *user)
{
    (void)user;
    if(nsent < 64) {
        size_t n = len < 511 ? len : 511;
        memcpy(sent[nsent], line, n);
        sent[nsent][n] = '\0';
        nsent++;
    }
    if(reenter_target) {
        size_t c = oui_feed(reenter_target, "RESET\n", 6);
        CHECK(c == 0, "re-entrant feed consumed %zu bytes", c);
    }
}

static void on_event(oui_ui_t *u, const oui_event_t *ev, void *user)
{
    (void)u;
    (void)user;
    if(ev->kind == OUI_EVENT_STATUS) return;
    if(ev->remote) host_remote++;
    else host_events++;
}

static void clear_sent(void) { nsent = 0; }

static const char *last_sent(void) { return nsent ? sent[nsent - 1] : ""; }

static bool sent_contains(const char *needle)
{
    for(int i = 0; i < nsent; i++)
        if(strstr(sent[i], needle)) return true;
    return false;
}

static void feed(const char *s) { oui_feed(ui, s, strlen(s)); }

/* Feed one line and expect an ERR with this code (or none if code is NULL). */
static void expect_err(const char *line, const char *code)
{
    clear_sent();
    char buf[2048];
    snprintf(buf, sizeof(buf), "%s\n", line);
    feed(buf);
    if(code) {
        char want[64];
        snprintf(want, sizeof(want), "ERR %s ", code);
        CHECK(nsent == 1 && strncmp(sent[0], want, strlen(want)) == 0, "line [%s]: wanted %s, got [%s]", line, want,
              last_sent());
    }
    else {
        CHECK(!sent_contains("ERR"), "line [%s]: unexpected [%s]", line, last_sent());
    }
}

static char dumpbuf[1 << 16];
static const char *dump(void)
{
    oui_dump(ui, dumpbuf, sizeof(dumpbuf));
    return dumpbuf;
}

static size_t heap_used(void)
{
    lv_mem_monitor_t m;
    lv_mem_monitor(&m);
    return m.total_size - m.free_size;
}

static size_t heap_blocks(void)
{
    lv_mem_monitor_t m;
    lv_mem_monitor(&m);
    return m.used_cnt;
}

static void flush_cb(lv_display_t *d, const lv_area_t *a, uint8_t *p)
{
    (void)a;
    (void)p;
    lv_display_flush_ready(d);
}

static lv_obj_t *mount;
static lv_group_t *group;

static oui_ui_t *make_ui(uint16_t nodes, uint8_t depth, uint16_t text, uint16_t line)
{
    oui_config_t cfg;
    oui_config_init(&cfg);
    cfg.parent = mount;
    cfg.group = group;
    cfg.send = send_cb;
    cfg.on_event = on_event;
    if(nodes) cfg.max_nodes = nodes;
    if(depth) cfg.max_depth = depth;
    if(text) cfg.max_text = text;
    if(line) cfg.max_line = line;
    return oui_create(&cfg);
}

static void run(uint32_t ms)
{
    for(uint32_t t = 0; t < ms; t += 5) {
        lv_tick_inc(5);
        lv_timer_handler();
        oui_poll(ui);
    }
}

/* ------------------------------------------------------------------ */

static void test_handshake(void)
{
    clear_sent();
    feed("HELLO 1\n");
    CHECK(nsent == 1 && strncmp(sent[0], "READY 1 nodes=128 depth=12 text=256 line=1024 opts=24", 52) == 0,
          "got [%s]", last_sent());
    CHECK(strstr(sent[0], "kinds=box,text,button,slider") != NULL, "kinds missing: [%s]", sent[0]);
    CHECK(strstr(sent[0], " charset=ascii ") != NULL, "charset missing: [%s]", sent[0]);
    clear_sent();
    feed("PING 7\n");
    CHECK(strcmp(last_sent(), "PONG 7") == 0, "got [%s]", last_sent());
    clear_sent();
    feed("BEGIN 3\nEND 3\n");
    CHECK(strcmp(last_sent(), "ACK 3") == 0, "got [%s]", last_sent());
    clear_sent();
    feed("   \n# a comment\n\r\n");
    CHECK(nsent == 0, "blank/comment lines produced [%s]", last_sent());
}

static void test_build_and_dump(void)
{
    feed("RESET\n"
         "NEW 1 0 0 box\nSET 1 key \"root\"\n"
         "NEW 2 1 0 text\nSET 2 text \"Studio \\\"A\\\" \\xe2\\x80\\x94 caf\xc3\xa9\"\nSET 2 variant title\n"
         "NEW 3 1 1 slider\nSET 3 key \"brightness\"\nSET 3 label \"Brightness\"\nSET 3 range 0 100 1 0\n"
         "SET 3 unit \"%\"\nVAL 3 40 0\n");
    const char *d = dump();
    CHECK(strstr(d, "\"text\":\"Studio \\\"A\\\" \xe2\x80\x94 caf\xc3\xa9\"") != NULL, "text escapes: %s", d);
    CHECK(strstr(d, "\"variant\":\"title\"") != NULL, "%s", d);
    CHECK(strstr(d, "\"key\":\"brightness\",\"label\":\"Brightness\",\"value\":40,\"min\":0,\"max\":100") != NULL, "%s",
          d);
    CHECK(oui_get_stats(ui)->nodes == 3, "nodes %u", oui_get_stats(ui)->nodes);
}

static void test_rejections(void)
{
    /* The tree from test_build_and_dump stays valid through every rejection. */
    const char *before = dump();
    char snapshot[8192];
    snprintf(snapshot, sizeof(snapshot), "%s", before);

    expect_err("NEW 9 1 0 text \"x", "syntax");          /* extra token */
    expect_err("SET 2 text \"unterminated", "syntax");
    expect_err("SET 2 text \"bad \\q escape\"", "syntax");
    expect_err("SET 2 text \"nul \\x00 byte\"", "syntax");
    expect_err("SET 2 text \"a\"b", "syntax");
    expect_err("SET 2 text \"raw\ttab\"", "syntax");
    expect_err("FROB 1", "op");
    expect_err("SET 99 text \"x\"", "id");
    expect_err("SET 0 text \"x\"", "syntax");
    expect_err("SET 70000 text \"x\"", "syntax");
    expect_err("NEW 2 1 0 text", "exists");
    expect_err("NEW 9 77 0 text", "parent");
    expect_err("NEW 9 2 0 text", "parent");               /* text is not a container */
    expect_err("NEW 9 1 0 hologram", "kind");
    expect_err("NEW 9 1 -1 text", "syntax");
    expect_err("SET 2 wobble 1", "prop");
    expect_err("SET 2 variant fancy", "value");
    expect_err("SET 2 variant \"title\"", "value");       /* enums are words, not strings */
    expect_err("SET 3 range 100 0 1 0", "value");          /* max < min */
    expect_err("SET 3 range 0 100 0 0", "value");          /* step 0 */
    expect_err("SET 3 range 0 2000000 1 0", "value");      /* too many steps */
    expect_err("SET 3 range 0 100 1 9", "value");          /* too many decimals */
    expect_err("SET 2 hidden 2", "value");
    expect_err("SET 2 key \"a key that is far too long for the key buffer\"", "value");
    expect_err("VAL 2 1 0", "prop");                       /* text has no value */
    expect_err("VAL 3 \"40\" 0", "value");                 /* slider takes a number */
    expect_err("VAL 3 40 -1", "syntax");
    expect_err("MOVE 1 3 0", "parent");
    expect_err("MOVE 99 0 0", "id");
    expect_err("DEL 99", "id");
    expect_err("SET 2 text 99999999999", "value");         /* text must be quoted */
    expect_err("STREAM \"done\"", "syntax");

    char longtext[400];
    memset(longtext, 'x', sizeof(longtext));
    longtext[0] = '"';
    strcpy(longtext + 300, "\"");
    char line[512];
    snprintf(line, sizeof(line), "SET 2 text %s", longtext);
    expect_err(line, "text"); /* 299 bytes > max_text 256 */

    CHECK(strcmp(snapshot, dump()) == 0, "tree changed by rejected ops:\n%s\n%s", snapshot, dump());
    CHECK(oui_get_stats(ui)->rejected >= 33, "rejected %u", oui_get_stats(ui)->rejected);
}

static void test_overlong_and_partial_lines(void)
{
    clear_sent();
    static char big[3000];
    memset(big, 'A', sizeof(big) - 2);
    big[sizeof(big) - 2] = '\n';
    big[sizeof(big) - 1] = '\0';
    feed(big);
    CHECK(nsent == 1 && strncmp(sent[0], "ERR line", 8) == 0, "got [%s]", last_sent());
    /* A line split across many feeds is assembled. */
    clear_sent();
    const char *l = "SET 2 text \"split across feeds\"\n";
    for(size_t i = 0; l[i]; i++) oui_feed(ui, l + i, 1);
    CHECK(nsent == 0 && strstr(dump(), "split across feeds"), "got [%s]", last_sent());
}

static void test_identity_focus_and_moves(void)
{
    feed("RESET\nNEW 1 0 0 box\nNEW 3 1 0 slider\nSET 3 key \"b\"\nSET 3 range 0 100 1 0\nVAL 3 40 0\nEND 1\n");
    lv_obj_t *slider = oui_find(ui, "b");
    CHECK(slider != NULL, "slider missing");
    CHECK(lv_group_get_focused(group) == slider, "first focusable should be focused");
    lv_group_send_data(group, LV_KEY_RIGHT); /* native key event */
    oui_poll(ui);
    CHECK(lv_slider_get_value(slider) == 41, "value %d", (int)lv_slider_get_value(slider));
    /* A late forward reference lands before the slider; then the slider moves into a new card. */
    feed("NEW 4 1 0 slider\nSET 4 key \"early\"\nNEW 5 1 1 box\nSET 5 title \"Card\"\nMOVE 3 5 0\nEND 2\n");
    CHECK(oui_find(ui, "b") == slider, "slider object was recreated");
    CHECK(lv_group_get_focused(group) == slider, "focus lost after insert/move");
    CHECK(lv_slider_get_value(slider) == 41, "value lost: %d", (int)lv_slider_get_value(slider));
    CHECK(strcmp(oui_focused_key(ui), "b") == 0, "focused key %s", oui_focused_key(ui));
    /* Focus order follows the tree: early (index 0 of root) before b (inside the card). */
    CHECK(lv_group_get_obj_by_index(group, 0) == oui_find(ui, "early"), "focus order wrong");
    CHECK(lv_group_get_obj_by_index(group, 1) == slider, "focus order wrong (b)");
    /* Cycles and over-deep moves are refused. */
    expect_err("MOVE 5 5 0", "cycle");
    expect_err("NEW 6 5 0 box", NULL);
    expect_err("MOVE 5 6 0", "cycle");
    /* Retitling keeps children; deleting the card deletes its subtree. */
    feed("SET 5 title \"Renamed\"\n");
    CHECK(strstr(dump(), "\"title\":\"Renamed\"") && oui_find(ui, "b") == slider, "%s", dump());
    uint16_t before = oui_get_stats(ui)->nodes;
    feed("DEL 5\n");
    CHECK(oui_get_stats(ui)->nodes == before - 3, "nodes %u -> %u", before, oui_get_stats(ui)->nodes);
    CHECK(oui_find(ui, "b") == NULL, "deleted slider still found");
    CHECK(lv_group_get_focused(group) == oui_find(ui, "early"), "focus did not move to a surviving widget");
}

static void test_value_conflicts_and_coalescing(void)
{
    feed("RESET\nNEW 1 0 0 slider\nSET 1 key \"b\"\nSET 1 range 0 100 1 0\nVAL 1 40 0\n");
    lv_obj_t *s = oui_find(ui, "b");
    clear_sent();
    host_events = 0;
    /* Three user edits in one frame become one change event. */
    lv_slider_set_value(s, 41, LV_ANIM_OFF);
    lv_obj_send_event(s, LV_EVENT_VALUE_CHANGED, NULL);
    lv_slider_set_value(s, 42, LV_ANIM_OFF);
    lv_obj_send_event(s, LV_EVENT_VALUE_CHANGED, NULL);
    lv_slider_set_value(s, 43, LV_ANIM_OFF);
    lv_obj_send_event(s, LV_EVENT_VALUE_CHANGED, NULL);
    /* A program value computed before the gateway saw the edit is ignored while the edit is pending... */
    feed("VAL 1 10 999\n");
    CHECK(lv_slider_get_value(s) == 43, "pending edit overwritten: %d", (int)lv_slider_get_value(s));
    oui_poll(ui);
    CHECK(nsent == 1, "expected one coalesced event, got %d", nsent);
    unsigned seq = 0;
    int val = 0;
    CHECK(sscanf(sent[0], "EV %u 1 change %d", &seq, &val) == 2 && val == 43, "got [%s]", sent[0]);
    CHECK(host_events == 1, "host saw %d events", host_events);
    /* ...and after it was sent, until the gateway acknowledges that sequence number. */
    char line[64];
    snprintf(line, sizeof(line), "VAL 1 10 %u\n", seq - 1);
    feed(line);
    CHECK(lv_slider_get_value(s) == 43, "stale VAL applied");
    CHECK(oui_get_stats(ui)->stale_values >= 2, "stale %u", oui_get_stats(ui)->stale_values);
    snprintf(line, sizeof(line), "VAL 1 10 %u\n", seq);
    host_remote = 0;
    feed(line);
    CHECK(lv_slider_get_value(s) == 10, "acknowledged VAL not applied: %d", (int)lv_slider_get_value(s));
    CHECK(host_remote == 1, "firmware hook not told about the program value");
    /* Programmatic values never echo back as events. */
    clear_sent();
    oui_poll(ui);
    CHECK(nsent == 0, "echo: [%s]", last_sent());
}

static void test_sync_reports_values(void)
{
    feed("RESET\nNEW 1 0 0 box\nNEW 2 1 0 slider\nSET 2 range 0 10 1 0\nVAL 2 7 100000\nNEW 3 1 1 text\n"
         "NEW 4 1 2 input\nVAL 4 \"typed offline\" 100000\n");
    clear_sent();
    feed("SYNC\n");
    CHECK(nsent == 2, "SYNC sent %d lines", nsent);
    CHECK(strstr(sent[0], " 2 change 7") != NULL, "[%s]", sent[0]);
    CHECK(strstr(sent[1], " 4 change \"typed offline\"") != NULL, "[%s]", nsent > 1 ? sent[1] : "");
    expect_err("SYNC 1", "syntax");
}

static void test_click_order_and_inputs(void)
{
    feed("RESET\nNEW 1 0 0 box\nNEW 2 1 0 input\nSET 2 key \"note\"\nNEW 3 1 1 button\nSET 3 label \"Send\"\n"
         "NEW 4 1 2 switch\nNEW 5 1 3 select\nSET 5 opts \"a\" \"Alpha\" \"b\" \"Beta\"\nSET 5 placeholder \"Pick\"\n"
         "NEW 6 1 4 list\nSET 6 opts \"x\" \"Ex\" \"y\" \"Why\"\n");
    lv_obj_t *ta = oui_find_id(ui, 2);
    lv_group_focus_obj(ta);
    clear_sent();
    lv_group_send_data(group, 'h');
    lv_group_send_data(group, 'i');
    lv_obj_send_event(oui_find_id(ui, 3), LV_EVENT_CLICKED, NULL); /* before any poll */
    CHECK(nsent == 2, "got %d lines", nsent);
    CHECK(strstr(sent[0], " 2 change \"hi\"") != NULL, "change must precede click: [%s]", sent[0]);
    CHECK(strstr(sent[1], " 3 click") != NULL, "[%s]", sent[1]);
    /* Select: VAL by key, unknown key shows the placeholder. */
    feed("VAL 5 \"b\" 1000\n");
    CHECK(strstr(dump(), "\"value\":\"b\",\"options\":[\"a\",\"b\"]") != NULL, "%s", dump());
    feed("VAL 5 \"zzz\" 1000\n");
    CHECK(strstr(dump(), "\"value\":\"\",\"options\":[\"a\",\"b\"],\"shown\":\"Pick\"") != NULL, "%s", dump());
    /* Options replaced: the chosen key survives if still offered. */
    feed("VAL 5 \"b\" 1000\nSET 5 opts \"c\" \"Gamma\" \"b\" \"Beta\"\n");
    CHECK(strstr(dump(), "\"value\":\"b\",\"options\":[\"c\",\"b\"]") != NULL, "%s", dump());
    /* List: native click on a row selects it. */
    clear_sent();
    lv_obj_t *list_obj = lv_obj_get_child(oui_find_id(ui, 6), 1);
    lv_obj_send_event(lv_obj_get_child(list_obj, 1), LV_EVENT_CLICKED, NULL);
    oui_poll(ui);
    CHECK(sent_contains(" 6 change \"y\""), "list click: [%s]", last_sent());
    /* Switch: VAL and native toggle. */
    feed("VAL 4 1 1000\n");
    CHECK(strstr(dump(), "\"kind\":\"switch\",\"label\":\"\",\"value\":true") != NULL, "%s", dump());
    expect_err("VAL 4 2 1000", "value");
    /* Text input: VAL replaces, an error label shows. */
    feed("VAL 2 \"server text\" 1000\nSET 2 error \"Required\"\n");
    CHECK(strstr(dump(), "\"value\":\"server text\",\"error\":\"Required\"") != NULL, "%s", dump());
}

static void test_limits(void)
{
    oui_ui_t *saved = ui;
    ui = make_ui(4, 2, 32, 128);
    CHECK(ui != NULL, "small ui");
    feed("NEW 1 0 0 box\nNEW 2 1 0 box\n");
    expect_err("NEW 3 2 0 text", "depth");
    expect_err("NEW 3 1 0 text", NULL);
    expect_err("NEW 4 1 0 text", NULL);
    expect_err("NEW 5 1 0 text", "nodes");
    expect_err("SET 3 text \"0123456789012345678901234567890123\"", "text");
    expect_err("SET 3 text \"0123456789012345678901234567890\"", NULL);
    char line[200];
    memset(line, 'x', sizeof(line));
    memcpy(line, "SET 3 text \"", 12);
    line[198] = '\n';
    line[199] = '\0';
    clear_sent();
    feed(line);
    CHECK(strncmp(last_sent(), "ERR line", 8) == 0, "got [%s]", last_sent());
    expect_err("SET 3 text \"still alive\"", NULL);
    oui_destroy(ui);
    ui = saved;
}

static void test_reentrancy(void)
{
    feed("RESET\nNEW 1 0 0 button\n");
    reenter_target = ui;
    lv_obj_send_event(oui_find_id(ui, 1), LV_EVENT_CLICKED, NULL);
    reenter_target = NULL;
    CHECK(oui_get_stats(ui)->reentrant >= 1, "re-entrant call not refused");
    CHECK(oui_find_id(ui, 1) != NULL, "re-entrant RESET was applied");
}

/* Data kinds: chart, pie, table and tabs validate their values and draw native widgets. */
static void test_data_kinds(void)
{
    feed("RESET\nNEW 1 0 0 chart\nSET 1 type bar\n");
    expect_err("SET 1 s0 10 20", "value");           /* more values than points (1) */
    expect_err("SET 1 points 3", NULL);
    expect_err("SET 1 s1 1 2 3", "value");           /* series are added in order */
    expect_err("SET 1 s0 10 none 30", NULL);
    expect_err("SET 1 s0 10 x 30", "value");
    expect_err("SET 1 s1 5 6", NULL);
    expect_err("SET 1 s4 1", "prop");
    expect_err("SET 1 range 5 5", "value");
    expect_err("SET 1 range 0 40", NULL);
    expect_err("SET 1 type pie", "value");
    expect_err("SET 1 labels \"Oct\" \"Nov\" \"Dec\"", NULL);
    expect_err("SET 1 labels", NULL);                /* an empty list is a value too */
    expect_err("SET 1 legend \"A\" \"B\" \"C\" \"D\" \"E\"", "value");
    expect_err("SET 1 legend \"A\" \"B\"", NULL);
    const char *d = dump();
    CHECK(strstr(d, "\"type\":\"bar\",\"points\":3,\"series\":[[10,null,30],[5,6,null]]") != NULL, "chart: %s", d);
    expect_err("SET 1 nseries 1", NULL);
    d = dump();
    CHECK(strstr(d, "\"series\":[[10,null,30]]") != NULL, "nseries: %s", d);

    feed("NEW 2 0 1 pie\n");
    expect_err("SET 2 slices \"A\" 1 \"B\"", "value");
    expect_err("SET 2 slices \"A\" -1", "value");
    expect_err("SET 2 slices A 1", "value");
    expect_err("SET 2 slices \"1\" 1 \"2\" 1 \"3\" 1 \"4\" 1 \"5\" 1 \"6\" 1 \"7\" 1 \"8\" 1 \"9\" 1", "value");
    expect_err("SET 2 slices \"Low\" 5 \"Med\" 3 \"High\" 2", NULL);
    expect_err("SET 2 slices \"None\" 0", NULL); /* an empty pie draws nothing, safely */
    expect_err("SET 2 donut 1", NULL);

    feed("NEW 3 0 2 table\n");
    expect_err("SET 3 cols 9", "value");
    expect_err("SET 3 cols 2", NULL);
    expect_err("SET 3 r1 \"a\" \"b\"", "value");     /* rows are added in order */
    expect_err("SET 3 r0 \"Name\" \"Year\"", NULL);
    expect_err("SET 3 r1 \"Python\" \"1991\" \"x\"", "value");
    expect_err("SET 3 r1 \"Python\" 1991", "value");
    expect_err("SET 3 r1 \"Python\"", NULL);           /* missing cells are empty */
    expect_err("SET 3 r01 \"x\"", "prop");
    expect_err("SET 3 r64 \"x\"", "prop");
    d = dump();
    CHECK(strstr(d, "\"cols\":2,\"cells\":[[\"Name\",\"Year\"],[\"Python\",\"\"]]") != NULL, "table: %s", d);
    expect_err("SET 3 rows 1", NULL);
    d = dump();
    CHECK(strstr(d, "\"cells\":[[\"Name\",\"Year\"]]") != NULL, "rows: %s", d);

    feed("NEW 4 0 3 tabs\nSET 4 titles \"One\" \"Two\"\nNEW 5 4 0 text\nSET 5 text \"first\"\nNEW 6 4 1 text\n"
         "SET 6 text \"second\"\n");
    d = dump();
    CHECK(strstr(d, "\"titles\":[\"One\",\"Two\"],\"selected\":0") != NULL, "tabs: %s", d);
    CHECK(strstr(d, "\"text\":\"first\"}") != NULL && strstr(d, "\"text\":\"second\",\"hidden\":true") != NULL,
          "only the first page shows: %s", d);
    expect_err("SET 4 selected 1", NULL);
    d = dump();
    CHECK(strstr(d, "\"text\":\"first\",\"hidden\":true") != NULL, "first page hidden: %s", d);
    feed("DEL 6\n");
    d = dump();
    CHECK(strstr(d, "\"text\":\"first\"}") != NULL, "the remaining page shows: %s", d);
    expect_err("SET 4 titles One", "value");
    feed("RESET\n");
}

/* matrix: cells from digit rows, drawn without an object per cell. pad: each press reports
 * its direction as a change, then a click; arrow keys act at once. */
static void test_matrix_and_pad(void)
{
    feed("RESET\nNEW 1 0 0 box\nSET 1 dir row\nNEW 2 1 0 matrix\n");
    expect_err("SET 2 cols 0", "value");
    expect_err("SET 2 cols 33", "value");
    expect_err("SET 2 cols 4", NULL);
    expect_err("SET 2 rows 3", NULL);
    expect_err("SET 2 r0 \"12\"", NULL);       /* a short row is padded with unlit cells */
    expect_err("SET 2 r1 \".9 3\"", NULL);     /* '.' and ' ' are unlit too */
    expect_err("SET 2 r2 \"12345\"", "value"); /* longer than cols */
    expect_err("SET 2 r2 \"12x4\"", "value");
    expect_err("SET 2 r2 1234", "value");      /* rows are strings */
    expect_err("SET 2 r3 \"1\"", "value");     /* beyond rows */
    expect_err("SET 2 r01 \"1\"", "prop");
    expect_err("SET 2 r32 \"1\"", "prop");
    expect_err("SET 2 cell 3", "value");
    expect_err("SET 2 cell 10", NULL);
    expect_err("SET 2 shape \"dot\"", "value"); /* keywords are bare */
    expect_err("SET 2 shape dot", NULL);
    expect_err("SET 2 pal \"mauve\"", "value");
    expect_err("SET 2 pal \"teal\" \"#102030\"", NULL);
    expect_err("SET 2 pal", NULL);             /* back to the default colours */
    const char *d = dump();
    CHECK(strstr(d, "\"kind\":\"matrix\",\"cols\":4,\"cell\":10,\"shape\":\"dot\",\"cells\":[\"12..\",\".9.3\",\"....\"]") != NULL,
          "matrix: %s", d);
    /* Its own size, even in a row: 4 x 3 cells at a 10 px pitch, less the last 2 px gap. */
    lv_obj_t *mo = oui_find_id(ui, 2);
    lv_obj_update_layout(mo);
    CHECK(lv_obj_get_width(mo) == 38 && lv_obj_get_height(mo) == 28, "matrix size %d x %d", (int)lv_obj_get_width(mo),
          (int)lv_obj_get_height(mo));
    /* Resizing keeps the cells both sizes share: the gateway resends only rows that changed. */
    expect_err("SET 2 rows 2", NULL);
    expect_err("SET 2 cols 5", NULL);
    d = dump();
    CHECK(strstr(d, "\"cells\":[\"12...\",\".9.3.\"]") != NULL, "resize: %s", d);
    run(30); /* draws it */

    feed("NEW 3 1 1 pad\nSET 3 key \"move\"\n");
    expect_err("SET 3 center \"Turn\"", NULL);
    expect_err("SET 3 center \"far too long a label\"", "value");
    expect_err("SET 3 center turn", "value");
    expect_err("VAL 3 \"left\" 0", NULL);
    CHECK(strstr(dump(), "\"kind\":\"pad\",\"key\":\"move\",\"center\":\"Turn\",\"value\":\"left\"") != NULL, "pad: %s", dump());
    expect_err("VAL 3 \"idle\" 0", NULL); /* text that is not a direction: no direction */
    CHECK(strstr(dump(), "\"center\":\"Turn\",\"value\":\"\"") != NULL, "pad idle: %s", dump());
    expect_err("VAL 3 7 0", "value");     /* the value is text */
    lv_obj_t *pad = oui_find_id(ui, 3);
    lv_group_focus_obj(pad);
    clear_sent();
    lv_group_send_data(group, LV_KEY_RIGHT);
    CHECK(nsent == 2 && strstr(sent[0], " 3 change \"right\"") && strstr(sent[1], " 3 click"), "right: [%s] [%s]", sent[0],
          sent[1]);
    clear_sent();
    lv_group_send_data(group, LV_KEY_UP);
    lv_group_send_data(group, LV_KEY_UP); /* the same direction again is a press again */
    CHECK(nsent == 4 && strstr(sent[2], " 3 change \"up\"") && strstr(sent[3], " 3 click"), "up twice: %d lines", nsent);
    CHECK(lv_buttonmatrix_get_selected_button(pad) == 4, "arrows moved the selection to %u",
          (unsigned)lv_buttonmatrix_get_selected_button(pad));
    /* Touch, Enter and an encoder push press a button of the matrix: the centre is "ok". */
    clear_sent();
    uint32_t centre = 4, down = 7, corner = 0;
    lv_obj_send_event(pad, LV_EVENT_VALUE_CHANGED, &centre);
    lv_obj_send_event(pad, LV_EVENT_VALUE_CHANGED, &down);
    lv_obj_send_event(pad, LV_EVENT_VALUE_CHANGED, &corner); /* a hidden corner sends nothing */
    CHECK(nsent == 4 && strstr(sent[0], " 3 change \"ok\"") && strstr(sent[2], " 3 change \"down\""), "buttons: [%s] [%s]",
          sent[0], sent[2]);
    /* Disabled while the stream runs: no presses. */
    feed("SET 3 disabled 1\n");
    clear_sent();
    lv_group_send_data(group, LV_KEY_LEFT);
    lv_obj_send_event(pad, LV_EVENT_VALUE_CHANGED, &centre);
    CHECK(nsent == 0, "a disabled pad sent [%s]", last_sent());
    feed("RESET\n");
}

/*
 * Build and RESET a 41-widget tree many times. After LVGL's own animations on
 * the host container (scrolling to a focused widget, scrollbar fades) finish,
 * the heap must be back where it was after the first round. A leak of even one
 * allocation per widget would add 40+ blocks per round. (Traced with a
 * backtrace-recording LVGL allocator: the only allocations alive between
 * rounds belong to LVGL's scroll animations and the top layer.)
 */
static void test_memory_returns_to_baseline(void)
{
    size_t warm_used = 0, warm_blocks = 0, max_used = 0, max_blocks = 0, last_used = 0;
    for(int round = 0; round < 12; round++) {
        feed("NEW 1 0 0 box\nSET 1 title \"T\"\nSET 1 style card\n");
        for(int i = 0; i < 40; i++) {
            char l[256];
            static const char *const kinds[] = {"text", "button", "slider", "switch", "input", "select", "list",
                                                "progress", "metric", "led", "knob", "check", "chart", "pie", "table", "tabs",
                                                "matrix", "pad"};
            snprintf(l, sizeof(l), "NEW %d 1 %d %s\nSET %d label \"Item %d\"\n", 10 + i, i, kinds[i % 18], 10 + i, i);
            feed(l);
        }
        feed("SET 15 opts \"a\" \"A\" \"b\" \"B\"\nSET 16 opts \"a\" \"A\"\nSET 15 placeholder \"P\"\nVAL 14 \"txt\" 0\n"
             "SET 22 points 3\nSET 22 s0 1 2 3\nSET 22 labels \"a\" \"b\" \"c\"\nSET 22 legend \"x\" \"y\"\n"
             "SET 23 slices \"a\" 1 \"b\" 2\nSET 24 cols 2\nSET 24 r0 \"h\" \"i\"\nSET 24 r1 \"j\" \"k\"\n"
             "SET 25 titles \"p\" \"q\"\nNEW 99 25 0 text\nSET 26 cols 4\nSET 26 rows 3\nSET 26 r1 \"0120\"\n"
             "SET 27 center \"Go\"\nSET 44 rows 9\n");
        run(50);
        feed("RESET\n");
        run(1000);
        size_t used = heap_used(), blocks = heap_blocks();
        if(round == 1) {
            warm_used = used;
            warm_blocks = blocks;
        }
        if(round >= 1) {
            if(used > max_used) max_used = used;
            if(blocks > max_blocks) max_blocks = blocks;
            last_used = used;
        }
    }
    CHECK(max_blocks <= warm_blocks, "heap blocks grew: warm %zu, max %zu", warm_blocks, max_blocks);
    CHECK(max_used <= warm_used, "heap grew: warm %zu, max %zu", warm_used, max_used);
    CHECK(last_used == warm_used, "heap changed: warm %zu, last %zu", warm_used, last_used);
    CHECK(oui_get_stats(ui)->nodes == 0, "nodes left after RESET: %u", oui_get_stats(ui)->nodes);
}

int main(void)
{
    lv_init();
    static uint8_t buf[320 * 20 * 2];
    lv_display_t *d = lv_display_create(320, 240);
    lv_display_set_color_format(d, LV_COLOR_FORMAT_RGB565);
    lv_display_set_flush_cb(d, flush_cb);
    lv_display_set_buffers(d, buf, NULL, sizeof(buf), LV_DISPLAY_RENDER_MODE_PARTIAL);
    group = lv_group_create();
    mount = lv_obj_create(lv_screen_active());
    lv_obj_set_size(mount, LV_PCT(100), LV_PCT(100));

    /* Warm up LVGL's lazily allocated state (child arrays, caches) with one full cycle. */
    ui = make_ui(0, 0, 0, 0);
    feed("NEW 1 0 0 box\nNEW 2 1 0 slider\nNEW 3 1 1 select\nEND 1\nRESET\n");
    run(20);
    oui_destroy(ui);
    run(1000);
    size_t before_create = heap_used(), blocks_before = heap_blocks();
    ui = make_ui(0, 0, 0, 0);
    CHECK(ui != NULL, "oui_create");

    test_handshake();
    test_build_and_dump();
    test_rejections();
    test_overlong_and_partial_lines();
    test_identity_focus_and_moves();
    test_value_conflicts_and_coalescing();
    test_sync_reports_values();
    test_click_order_and_inputs();
    test_limits();
    test_reentrancy();
    test_data_kinds();
    test_matrix_and_pad();
    test_memory_returns_to_baseline();

    oui_destroy(ui);
    run(1000);
    /* Same number of live allocations; LVGL may have grown one of its own arrays a little. */
    CHECK(heap_blocks() == blocks_before && heap_used() <= before_create + 64,
          "heap after destroy %zu (%zu blocks), before create %zu (%zu blocks)", heap_used(), heap_blocks(),
          before_create, blocks_before);

    {
        oui_config_t bad;
        oui_config_init(&bad);
        CHECK(oui_create(&bad) == NULL, "config without parent accepted");
        bad.parent = lv_screen_active();
        bad.charset = (oui_charset_t)3;
        CHECK(oui_create(&bad) == NULL, "unknown charset accepted");
    }

    printf("%s: %d checks, %d failures\n", failures ? "FAIL" : "PASS", checks, failures);
    return failures ? 1 : 0;
}
