import { loadDepartmentIndex, loadDepartment } from "../dataLoader.js";
import { createStore } from "../state.js";
import { computeCourseStats, computeYearlySeries, computeOverall } from "../metrics.js";
import { createScatterPlot } from "../charts/scatterPlot.js";
import { createLineChart } from "../charts/lineChart.js";
import { escapeHtml } from "../charts/tooltip.js";
import { t, formatNumber, formatPercent, formatGrade } from "../i18n.js";
import { onSettingsChange } from "../settings.js";

const DEFAULT_DEPARTMENT = "deti";
const DEFAULT_DEGREE_PATTERN = /^LICENCIATURA EM ENGENHARIA INFORMÁTICA/;
const MIN_ENROLLED = 5;
// css variables, so each course keeps its slot and the color follows the theme
const SERIES_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)"];
const MAX_COURSES = SERIES_COLORS.length;
const NO_COURSES = [];
const fold = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const KNOWN_CYCLES = ["L1", "M2"];
const cycleLabel = cycle => KNOWN_CYCLES.includes(cycle) ? t(`dm.cycle.${cycle}`) : cycle;
const DEFAULT_PHASE = "all";
const PHASES = ["all", "resit", "normal"];
const phaseOptions = () => PHASES.map(value => ({ value, label: t(`dm.phase.${value}`) }));
const phaseShort = phase => t(`dm.phaseShort.${phase}`);
const DEFAULT_LINE_METRIC = "pass";
const LINE_VALUE = { pass: p => p.passRate, fail: p => p.failRate, grade: p => p.meanGrade };
const formatKpi = (metric, value) => metric === "grade" ? formatGrade(value) : `${Math.round(value * 100)}%`;

// filters live in the link (#/degree-management?department=...), so back, reload and shared links restore them
function readLink(params) {
    const keys = ["department", "cycle", "degree", "from", "to", "phase", "metric", "course"];
    if (!keys.some(key => params.has(key))) return null;
    return {
        department: params.get("department") ?? "",
        cycle: params.get("cycle") ?? "",
        degree: params.get("degree"), // null: default degree, "": all degrees
        from: params.has("from") ? +params.get("from") : null,
        to: params.has("to") ? +params.get("to") : null,
        phase: PHASES.includes(params.get("phase")) ? params.get("phase") : DEFAULT_PHASE,
        metric: params.get("metric") in LINE_VALUE ? params.get("metric") : DEFAULT_LINE_METRIC,
        courses: params.getAll("course"),
    };
}

export function initDegreeManagement(params = new URLSearchParams()) {
    const linked = readLink(params);
    const $ = id => document.getElementById(id);
    const elements = {
        department: $("filter-department"), degree: $("filter-degree"), cycle: $("filter-cycle"),
        yearFrom: $("filter-year-from"), yearTo: $("filter-year-to"), phase: $("filter-phase"), reset: $("btn-reset"),
        scatterBox: $("scatter-chart"), lineBox: $("line-chart"),
        courseBadge: $("course-count-badge"), scatterFooter: $("scatter-footer"),
        lineTitle: $("line-title"), kpiValue: $("kpi-value"), kpiLabel: $("kpi-label"), callout: $("trend-callout"),
        scatterStatus: $("scatter-status"),
        lineMetric: $("line-metric"),
        search: $("course-search"), searchInput: $("course-search-input"), searchOptions: $("course-search-options"),
        chips: $("course-chips"),
    };

    const store = createStore({
        department: DEFAULT_DEPARTMENT, degree: "", cycle: "", yearFrom: null, yearTo: null, selectedCourses: NO_COURSES,
        phase: DEFAULT_PHASE, lineMetric: DEFAULT_LINE_METRIC,
    });

    const scatter = createScatterPlot(elements.scatterBox, {
        onSelect: course => toggleCourse(course),
        onHover: course => setHover(course),
    });
    const line = createLineChart(elements.lineBox, {
        onHover: course => setHover(course),
        onCourseClick: course => { location.hash = `#/course-regence?course=${encodeURIComponent(course)}`; },
        onAverageClick: () => {
            const { department, yearFrom, yearTo } = store.get();
            const params = new URLSearchParams({ department });
            if (yearFrom === yearTo) params.set("year", String(yearFrom));
            location.hash = `#/quality-retention?${params}`;
        },
    });

    let departments = [];
    let departmentRows = [];
    let latestRequest = 0;
    let currentStats = [];
    let activeOption = -1;
    let hoveredCourse = null;

    // one hovered course is highlighted in the scatter, the lines, the tags and the callout at once
    function setHover(course, force = false) {
        const next = store.get().selectedCourses.some(s => s.course === course) ? course : null;
        if (next === hoveredCourse && !force) return; // the line chart reports on every mousemove
        hoveredCourse = next;
        scatter.highlight(hoveredCourse);
        line.highlight(hoveredCourse);
        const dim = d => hoveredCourse !== null && d.course !== hoveredCourse;
        d3.select(elements.chips).selectAll(".course-chip").classed("dimmed", dim);
        d3.select(elements.callout).selectAll(".callout-row").classed("dimmed", dim);
    }

    // selection keeps each course's color until it is removed, so survivors never repaint
    function toggleCourse(course) {
        const selected = store.get().selectedCourses;
        if (selected.some(s => s.course === course)) {
            store.set({ selectedCourses: selected.filter(s => s.course !== course) });
        } else if (selected.length < MAX_COURSES) {
            const used = new Set(selected.map(s => s.color));
            const color = SERIES_COLORS.find(c => !used.has(c));
            store.set({ selectedCourses: [...selected, { course, color }] });
        }
    }

    // Filter population

    const setOptions = (select, options, value) => {
        d3.select(select).selectAll("option").data(options, d => d.value).join("option")
            .attr("value", d => d.value).text(d => d.label);
        select.value = value;
    };

    function populateDegrees(preferred, { allowAll = false } = {}) {
        const { cycle } = store.get();
        const counts = d3.rollup(departmentRows.filter(r => !cycle || r.cycle === cycle), v => v.length, r => r.degree);
        const degrees = Array.from(counts.keys()).sort(d3.ascending);
        const options = [{ value: "", label: t("dm.allDegrees") }, ...degrees.map(d => ({ value: d, label: d }))];
        const fallback = degrees.find(d => DEFAULT_DEGREE_PATTERN.test(d))
            ?? d3.greatest(degrees, d => counts.get(d)) ?? "";
        const degree = degrees.includes(preferred) || (allowAll && preferred === "") ? preferred : fallback;
        setOptions(elements.degree, options, degree);
        return degree;
    }

    function populateCycles(preferred = "") {
        const cycles = Array.from(new Set(departmentRows.map(r => r.cycle))).sort(d3.ascending);
        setOptions(elements.cycle, [{ value: "", label: t("dm.allCycles") },
            ...cycles.map(c => ({ value: c, label: cycleLabel(c) }))], cycles.includes(preferred) ? preferred : "");
    }

    function populateYears(preferredFrom, preferredTo) {
        const [minYear, maxYear] = d3.extent(departmentRows, r => r.year);
        const years = d3.range(minYear, maxYear + 1).map(y => ({ value: String(y), label: String(y) }));
        const from = preferredFrom >= minYear && preferredFrom <= maxYear ? preferredFrom : minYear;
        const to = preferredTo >= minYear && preferredTo <= maxYear ? preferredTo : maxYear;
        setOptions(elements.yearFrom, years, String(from));
        setOptions(elements.yearTo, years, String(to));
        return { yearFrom: from, yearTo: to };
    }

    async function changeDepartment(departmentId, { keepRange = true, link = null } = {}) {
        const requestId = ++latestRequest;
        elements.scatterStatus.textContent = t("dm.loadingDepartment");
        elements.scatterStatus.hidden = false;
        try {
            const rows = await loadDepartment(departmentId);
            if (requestId !== latestRequest) return; // a newer request superseded this one
            departmentRows = rows;
            elements.department.value = departmentId;
            elements.scatterStatus.hidden = true;
            if (link) {
                applyLink(departmentId, link);
                return;
            }
            populateCycles();
            const degree = populateDegrees(keepRange ? store.get().degree : "");
            const range = populateYears(keepRange ? store.get().yearFrom : null, keepRange ? store.get().yearTo : null);
            store.set({ department: departmentId, cycle: "", degree, selectedCourses: NO_COURSES, ...range });
            refresh();
        } catch (error) {
            if (requestId !== latestRequest) return;
            console.error(error);
            elements.scatterStatus.textContent = t("dm.loadError");
        }
    }

    // restores the filters from a link; anything invalid for this department falls back to its default
    function applyLink(departmentId, link) {
        populateCycles(link.cycle);
        store.set({ cycle: elements.cycle.value });
        const degree = populateDegrees(link.degree ?? "", { allowAll: link.degree === "" });
        const range = populateYears(link.from, link.to);
        setOptions(elements.phase, phaseOptions(), link.phase);
        const courses = [...new Set(link.courses)].slice(0, MAX_COURSES)
            .map((course, i) => ({ course, color: SERIES_COLORS[i] }));
        store.set({
            department: departmentId, degree, phase: link.phase, lineMetric: link.metric,
            selectedCourses: courses.length ? courses : NO_COURSES, ...range,
        });
        refresh(); // courses that are not in the scatter for these filters are dropped here
    }

    // writes the current filters into the link without a new navigation
    function syncLink() {
        if (!location.hash.startsWith("#/degree-management")) return; // another page is already loading
        const { department, cycle, degree, yearFrom, yearTo, phase, lineMetric, selectedCourses } = store.get();
        const query = new URLSearchParams({ department });
        if (cycle) query.set("cycle", cycle);
        query.set("degree", degree);
        query.set("from", String(yearFrom));
        query.set("to", String(yearTo));
        if (phase !== DEFAULT_PHASE) query.set("phase", phase);
        if (lineMetric !== DEFAULT_LINE_METRIC) query.set("metric", lineMetric);
        selectedCourses.forEach(({ course }) => query.append("course", course));
        history.replaceState(null, "", `#/degree-management?${query}`);
    }

    function filteredRows() {
        const { degree, cycle, yearFrom, yearTo } = store.get();
        return departmentRows.filter(r => (!degree || r.degree === degree)
            && (!cycle || r.cycle === cycle) && r.year >= yearFrom && r.year <= yearTo);
    }

    function refresh() {
        if (departmentRows.length === 0) return;
        const state = store.get();
        const rows = filteredRows();
        const stats = computeCourseStats(rows, state.phase).filter(s => s.enrolled >= MIN_ENROLLED);

        currentStats = stats;

        const visible = new Set(stats.map(s => s.course));
        if (state.selectedCourses.some(s => !visible.has(s.course))) {
            store.set({ selectedCourses: state.selectedCourses.filter(s => visible.has(s.course)) });
            return; // the store update triggers refresh again
        }

        syncLink();

        const median = d3.median(stats, s => s.enrolled) ?? 0;
        const critical = stats.filter(s => s.failRate >= 0.5 && s.enrolled >= median).length;
        elements.courseBadge.textContent = t("dm.badge", { n: stats.length });
        elements.scatterFooter.textContent = t("dm.footer", {
            n: stats.length, phase: phaseShort(state.phase), critical, median: Math.round(median), min: MIN_ENROLLED,
        });
        scatter.update(stats, new Map(state.selectedCourses.map(s => [s.course, s.color])));

        renderChips(state.selectedCourses);
        renderOptions();
        renderTrend(rows, stats, state);
        setHover(hoveredCourse, true);
    }

    function renderTrend(rows, stats, state) {
        const { yearFrom, yearTo, selectedCourses, degree, phase, lineMetric } = state;
        const degreeLabel = t(degree ? "dm.degreeAverage" : "dm.departmentAverage");
        const degreePoints = computeYearlySeries(rows, yearFrom, yearTo, phase);
        const courses = selectedCourses.map(({ course, color }) => ({
            label: course, color,
            points: computeYearlySeries(rows.filter(r => r.course === course), yearFrom, yearTo, phase),
        }));

        elements.lineTitle.textContent = t("dm.lineTitleRange", {
            title: t(`dm.lineTitle.${lineMetric}`), from: String(yearFrom), to: String(yearTo), phase: phaseShort(phase),
        });
        line.update({ fromYear: yearFrom, toYear: yearTo, metric: lineMetric, degree: { label: degreeLabel, points: degreePoints }, courses });
        d3.select(elements.lineMetric).selectAll("button")
            .classed("active", function () { return this.dataset.metric === lineMetric; })
            .attr("aria-pressed", function () { return String(this.dataset.metric === lineMetric); });

        // kpi follows the most recently added course, or the average when nothing is selected
        const focus = courses.at(-1);
        const shown = focus ? focus.points : degreePoints;
        const valueOf = LINE_VALUE[lineMetric];
        const latest = [...shown].reverse().find(p => valueOf(p) != null);
        elements.kpiValue.textContent = latest ? formatKpi(lineMetric, valueOf(latest)) : "-";
        elements.kpiLabel.textContent = latest
            ? `${focus?.label ?? degreeLabel} · ${latest.year}` : t("dm.noRange");

        const overall = computeOverall(rows, phase);
        if (courses.length === 0) {
            elements.callout.className = "callout";
            elements.callout.textContent = t("dm.hint");
            return;
        }
        elements.callout.className = "callout active";
        elements.callout.innerHTML = selectedCourses.map(({ course, color }) => {
            const stat = stats.find(s => s.course === course);
            const delta = (stat.passRate - overall.passRate) * 100;
            return `<div class="callout-row"><span class="swatch" style="background:${color}"></span>${t("dm.calloutRow", {
                course: `<strong>${escapeHtml(course)}</strong>`, fail: formatPercent(stat.failRate), n: stat.enrolled,
                delta: formatNumber(Math.abs(delta), 1), direction: t(delta < 0 ? "dm.below" : "dm.above"),
                average: degreeLabel.toLowerCase(),
            })}</div>`;
        }).join("") + `<div class="callout-note">${t("dm.averageNote", {
            average: degreeLabel, averageLower: degreeLabel.toLowerCase(), rate: formatPercent(overall.passRate),
        })}</div>`;
        d3.select(elements.callout).selectAll(".callout-row").data(selectedCourses)
            .on("mouseenter", (_, d) => setHover(d.course))
            .on("mouseleave", () => setHover(null));
    }

    function renderChips(selected) {
        const chips = d3.select(elements.chips).selectAll("span.course-chip").data(selected, d => d.course).join(enter => {
            const chip = enter.append("span").attr("class", "course-chip");
            chip.append("span").attr("class", "swatch");
            chip.append("span").attr("class", "course-chip-label");
            chip.append("button").attr("type", "button").attr("class", "course-chip-remove")
                .html('<i class="fi fi-br-cross-small"></i>');
            return chip;
        });
        chips.select(".swatch").style("background", d => d.color);
        chips.select(".course-chip-label").text(d => d.course).attr("title", d => d.course);
        chips.on("mouseenter", (_, d) => setHover(d.course)).on("mouseleave", () => setHover(null));
        chips.select(".course-chip-remove").attr("aria-label", d => t("dm.removeCourse", { course: d.course }))
            .on("click", (_, d) => toggleCourse(d.course));
        elements.searchInput.disabled = currentStats.length === 0;
    }

    function matchingStats() {
        const query = fold(elements.searchInput.value.trim());
        return currentStats.filter(s => !query || fold(s.course).includes(query))
            .sort((a, b) => d3.ascending(a.course, b.course));
    }

    function renderOptions() {
        const open = elements.search.classList.contains("open");
        elements.searchInput.setAttribute("aria-expanded", String(open));
        if (!open) return;
        const selected = new Map(store.get().selectedCourses.map(s => [s.course, s.color]));
        const full = selected.size >= MAX_COURSES;
        const matches = matchingStats();
        activeOption = Math.min(activeOption, matches.length - 1);

        const box = d3.select(elements.searchOptions);
        box.selectAll("div.course-empty").data(matches.length ? [] : [t("dm.noMatch")]).join("div")
            .attr("class", "course-empty").text(d => d);
        box.selectAll("div.course-note").data(full ? [t("dm.capNote", { max: MAX_COURSES })] : [])
            .join("div").attr("class", "course-note").text(d => d);

        const options = box.selectAll("div.course-option").data(matches, d => d.course).join(enter => {
            const option = enter.append("div").attr("class", "course-option").attr("role", "option");
            option.append("span").attr("class", "swatch");
            option.append("span").attr("class", "course-option-name");
            option.append("span").attr("class", "course-option-meta");
            return option;
        }).order();
        options
            .classed("active", (_, i) => i === activeOption)
            .classed("selected", d => selected.has(d.course))
            .classed("disabled", d => full && !selected.has(d.course))
            .attr("aria-selected", d => selected.has(d.course))
            // mousedown keeps the input focused, so the list stays open for picking several courses
            .on("mousedown", (event, d) => { event.preventDefault(); toggleCourse(d.course); });
        options.select(".swatch").style("background", d => selected.get(d.course) ?? "transparent");
        options.select(".course-option-name").text(d => d.course);
        options.select(".course-option-meta").text(d => t("dm.optionMeta", { fail: formatPercent(d.failRate), n: d.enrolled }));
        box.selectAll("div.course-note").lower();
    }

    function setSearchOpen(open) {
        elements.search.classList.toggle("open", open);
        if (!open) activeOption = -1;
        renderOptions();
    }

    elements.searchInput.addEventListener("focus", () => setSearchOpen(true));
    elements.searchInput.addEventListener("blur", () => setSearchOpen(false));
    elements.searchInput.addEventListener("input", () => { activeOption = 0; setSearchOpen(true); });
    elements.searchInput.addEventListener("keydown", event => {
        const matches = matchingStats();
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            activeOption = Math.max(0, Math.min(matches.length - 1, activeOption + step));
            setSearchOpen(true);
            elements.searchOptions.querySelector(".course-option.active")?.scrollIntoView({ block: "nearest" });
        } else if (event.key === "Enter" && matches[activeOption]) {
            event.preventDefault();
            toggleCourse(matches[activeOption].course);
        } else if (event.key === "Escape") {
            elements.searchInput.blur();
        }
    });

    elements.department.addEventListener("change", () => changeDepartment(elements.department.value, { keepRange: true }));

    elements.cycle.addEventListener("change", () => {
        store.set({ cycle: elements.cycle.value });
        const degree = populateDegrees(store.get().degree);
        store.set({ degree, selectedCourses: NO_COURSES });
        refresh();
    });

    elements.degree.addEventListener("change", () => {
        store.set({ degree: elements.degree.value, selectedCourses: NO_COURSES });
        refresh();
    });

    function onYearChange(changed) {
        let from = +elements.yearFrom.value;
        let to = +elements.yearTo.value;
        if (from > to) { // keep the range valid by moving the other end
            if (changed === "from") to = from; else from = to;
            elements.yearFrom.value = String(from);
            elements.yearTo.value = String(to);
        }
        store.set({ yearFrom: from, yearTo: to });
        refresh();
    }
    elements.lineMetric.addEventListener("click", event => {
        const button = event.target.closest("button[data-metric]");
        if (!button || button.dataset.metric === store.get().lineMetric) return;
        store.set({ lineMetric: button.dataset.metric });
        refresh();
    });

    elements.phase.addEventListener("change", () => {
        store.set({ phase: elements.phase.value });
        refresh();
    });

    elements.yearFrom.addEventListener("change", () => onYearChange("from"));
    elements.yearTo.addEventListener("change", () => onYearChange("to"));

    elements.reset.addEventListener("click", () => {
        setOptions(elements.phase, phaseOptions(), DEFAULT_PHASE);
        elements.searchInput.value = "";
        store.set({ selectedCourses: NO_COURSES, phase: DEFAULT_PHASE, lineMetric: DEFAULT_LINE_METRIC });
        changeDepartment(DEFAULT_DEPARTMENT, { keepRange: false });
    });

    // Selection is the only state change that does not go through a filter handler.
    const unsubscribe = store.subscribe((state, changed) => {
        if (changed.length === 1 && changed[0] === "selectedCourses") refresh();
    });

    // option labels and every chart string depend on the language, colors on the theme
    const offSettings = onSettingsChange(() => {
        setOptions(elements.phase, phaseOptions(), store.get().phase);
        if (departmentRows.length === 0) {
            if (!elements.scatterStatus.hidden) elements.scatterStatus.textContent = t("dm.loadingDepartment");
            return;
        }
        populateCycles(store.get().cycle);
        // only relabel, re-populating would swap "all degrees" for the default degree
        elements.degree.querySelector('option[value=""]').textContent = t("dm.allDegrees");
        refresh();
    });

    // Bootstrap

    elements.lineTitle.textContent = t("dm.lineTitle");
    elements.callout.textContent = t("dm.hint");
    elements.scatterStatus.textContent = t("common.loading");
    setOptions(elements.phase, phaseOptions(), DEFAULT_PHASE);
    loadDepartmentIndex().then(index => {
        departments = index;
        const department = departments.some(d => d.id === linked?.department) ? linked.department : DEFAULT_DEPARTMENT;
        setOptions(elements.department,
            departments.map(d => ({ value: d.id, label: `${d.id.toUpperCase()} - ${d.name}` })), department);
        return changeDepartment(department, { keepRange: false, link: linked });
    }).catch(error => {
        console.error(error);
        elements.scatterStatus.textContent = t("dm.indexError");
        elements.scatterStatus.hidden = false;
    });

    return () => { unsubscribe(); offSettings(); latestRequest++; };
}
