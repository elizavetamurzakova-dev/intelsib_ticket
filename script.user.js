// ==UserScript==
// @name         LK Intelsib — подсветка просмотренных тикетов
// @namespace    https://lk.intelsib.ru/
// @version      1.6
// @updateURL    https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @downloadURL  https://raw.githubusercontent.com/elizavetamurzakova-dev/intelsib_ticket/main/script.user.js
// @description  Подсвечивает новые тикеты, которые открывали, но не отвечали. Куки viewedIds.
// @author       you
// @match        https://lk.intelsib.ru/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    function waitForJQuery(cb, tries) {
        tries = tries || 0;
        if (window.jQuery) return cb(window.jQuery);
        if (tries > 50) {
            console.warn('[viewed] jQuery не найден');
            return;
        }
        setTimeout(function () { waitForJQuery(cb, tries + 1); }, 100);
    }

    waitForJQuery(function ($) {

        /* ========== Глобальная переменная для текущего тикета ========== */
        var currentTicketId = null;
        var currentTicketWasViewed = false; // был ли открытый тикет подсвечен

        /* ========== Помощники для куки ========== */
        function getCookie(name) {
            var m = document.cookie.match('(^|;)\\s*' + name + '\\s*=\\s*([^;]+)');
            return m ? decodeURIComponent(m[2]) : null;
        }
        function setCookie(name, value, days) {
            var d = new Date();
            d.setTime(d.getTime() + days * 24 * 60 * 60 * 1000);
            document.cookie = name + '=' + encodeURIComponent(value) + ';expires=' + d.toUTCString() + ';path=/';
        }

        function getViewedIds() {
            var raw = getCookie('viewedIds');
            try {
                return raw ? JSON.parse(raw) : [];
            } catch (e) {
                console.warn('[viewed] Ошибка парсинга куки viewedIds:', raw);
                return [];
            }
        }
        function saveViewedIds(ids) {
            setCookie('viewedIds', JSON.stringify(ids), 30);
        }

        function normalizeId(id) {
            return String(id == null ? '' : id).trim().replace(/\s+/g, ' ');
        }

        function isViewed(rowId) {
            var id = normalizeId(rowId);
            return getViewedIds().indexOf(id) !== -1;
        }

        function findRowById(rowId) {
            var id = normalizeId(rowId);
            var $row = $('table.table tr[data-key="' + id + '"]');
            if ($row.length) return $row;
            return $('table.table tr').filter(function () {
                return normalizeId($(this).find('td').first().text()) === id;
            });
        }

        /* ========== 0. Вставка галочки в модалку ========== */
        function ensureCheckbox() {
            var $closeBtn = $('#ticketModal button.close').first();
            if (!$closeBtn.length) return;
            if ($('#ticketModal .ignore-viewed-wrap').length) return;

            var $wrap = $(
                '<label class="ignore-viewed-wrap" style="display:inline-flex;align-items:center;gap:6px;margin-right:10px;font-weight:normal;cursor:pointer;">' +
                    '<input type="checkbox" id="ignoreViewed" style="margin:0;">' +
                    '<span>Не отмечать как просмотренный</span>' +
                '</label>'
            );
            $closeBtn.before($wrap);
        }

        /* ========== 1. Клик по тикету ========== */
        $(document).on('click', 'tr.newMessage', function () {
            var $row = $(this);
            var rowId = normalizeId(
                $row.attr('data-key') || $row.find('td').first().text()
            );

            var wasViewed = $row.hasClass('viewed-ticket');

            currentTicketId = rowId;
            currentTicketWasViewed = wasViewed;

            $('#ticketModal').data('sent', false).data('rowId', rowId);
            $('#ignoreViewed').prop('checked', false);

            console.log('[viewed] КЛИК ПО ТИКЕТУ → rowId =', rowId);
            console.log('[viewed] Был ли тикет подсвечен (viewed-ticket):', wasViewed);
            console.log('[viewed] currentTicketId =', currentTicketId);
            console.log('[viewed] data("rowId") в модалке =', $('#ticketModal').data('rowId'));
            console.log('[viewed] Уже в viewedIds:', isViewed(rowId));
            console.log('[viewed] viewedIds сейчас:', getViewedIds());
        });

        /* ========== 2. Кнопка «Отправить» ========== */
        $(document).on('click', '#ticketModal button, #ticketModal input[type="submit"], #ticketModal input[type="button"], #ticketModal a', function () {
            var $btn = $(this);
            var btnText = ($btn.text() || $btn.val() || '').trim().toLowerCase();

            console.log('[viewed] Клик по кнопке в модалке:', btnText);

            if (btnText.indexOf('отправить') === -1) return;

            var $m = $('#ticketModal');
            $m.data('sent', true);

            var rowId = currentTicketId;
            if (rowId === undefined || rowId === null || rowId === '') {
                rowId = $m.data('rowId');
            }
            console.log('[viewed] rowId при отправке (до резерва) =', rowId);
            console.log('[viewed] Открытый тикет был подсвечен (viewed-ticket):', currentTicketWasViewed);

            // Резерв: если rowId всё ещё null — ищем активную строку
            if (rowId === undefined || rowId === null || rowId === '') {
                var $active = $('table.table tr.selected, table.table tr.active, table.table tr.info, table.table tr.success').first();
                if (!$active.length) {
                    $active = $('table.table tr[data-key]').first();
                }
                if ($active.length) {
                    rowId = normalizeId($active.attr('data-key') || $active.find('td').first().text());
                    currentTicketId = rowId;
                    currentTicketWasViewed = $active.hasClass('viewed-ticket');
                    console.log('[viewed] Резервный rowId =', rowId, '| был подсвечен:', currentTicketWasViewed);
                }
            }

            if (rowId === undefined || rowId === null || rowId === '') {
                console.warn('[viewed] rowId не найден — ID не будет удалён');
                return;
            }

            rowId = normalizeId(rowId);

            var ignore = $('#ignoreViewed').prop('checked');
            var ids = getViewedIds();
            var idx = ids.indexOf(rowId);

            console.log('[viewed] viewedIds до отправки:', ids);
            console.log('[viewed] Ищем rowId в viewedIds:', rowId, '→ индекс', idx);

            if (idx !== -1) {
                ids.splice(idx, 1);
                saveViewedIds(ids);
                console.log('[viewed] ID удалён из viewedIds при отправке');
            } else {
                console.log('[viewed] ID не найден в viewedIds — пробуем аварийный поиск');
                var $openedRow = $('table.table tr.newMessage').filter(function () {
                    return normalizeId($(this).find('td').first().text()) === rowId;
                });
                if ($openedRow.length) {
                    var altId = normalizeId($openedRow.attr('data-key') || $openedRow.find('td').first().text());
                    var altIdx = ids.indexOf(altId);
                    if (altIdx !== -1) {
                        ids.splice(altIdx, 1);
                        saveViewedIds(ids);
                        console.log('[viewed] Аварийно удалили альтернативный ID:', altId);
                    } else {
                        console.log('[viewed] Аварийный ID тоже не найден:', altId);
                    }
                } else {
                    console.log('[viewed] Открытая строка newMessage не найдена');
                }
            }

            findRowById(rowId).removeClass('viewed-ticket');

            console.log('[viewed] Отправить → sent = true | ignore =', ignore);
            console.log('[viewed] куки viewedIds после отправки:', getCookie('viewedIds'));
        });

        /* ========== 3. Закрытие ========== */
        $(document).on('click', '#ticketModal button.close', function () {
            var $m = $('#ticketModal');
            var sent  = $m.data('sent');
            var rowId = currentTicketId;
            if (rowId === undefined || rowId === null || rowId === '') {
                rowId = $m.data('rowId');
            }

            if (rowId === undefined || rowId === null || rowId === '') {
                console.log('[viewed] Пропуск: rowId не найден');
                return;
            }

            rowId = normalizeId(rowId);

            var ignore = $('#ignoreViewed').prop('checked');
            var ids = getViewedIds();
            var idx = ids.indexOf(rowId);

            console.log('[viewed] Закрыть → sent =', sent, '| rowId =', rowId, '| ignore =', ignore);
            console.log('[viewed] Был ли открытый тикет подсвечен (viewed-ticket):', currentTicketWasViewed);
            console.log('[viewed] Был в viewedIds до закрытия:', idx !== -1);

            if (ignore) {
                if (idx !== -1) {
                    ids.splice(idx, 1);
                    saveViewedIds(ids);
                }
                findRowById(rowId).removeClass('viewed-ticket');
                console.log('[viewed] Галочка стоит → ID не отмечается');
            } else if (sent === false) {
                if (idx === -1) {
                    ids.push(rowId);
                    saveViewedIds(ids);
                    console.log('[viewed] Не ответили → добавили в viewedIds');
                } else {
                    console.log('[viewed] Не ответили → уже был в viewedIds, повторно не добавляем');
                }
            } else {
                if (idx !== -1) {
                    ids.splice(idx, 1);
                    saveViewedIds(ids);
                }
                console.log('[viewed] Ответили → ничего не добавляем');
            }

            console.log('[viewed] куки viewedIds после закрытия:', getCookie('viewedIds'));
        });

        /* ========== 4. Подсветка ========== */
        function highlightViewedTickets() {
            var viewedIds = getViewedIds();
            if (!viewedIds.length) {
                $('table.table tr[data-key]').removeClass('viewed-ticket');
                return;
            }
            $('table.table.table-striped.table-bordered.table-hover tr[data-key]').each(function () {
                var $row = $(this);
                var key = normalizeId($row.data('key') || $row.find('td').first().text());
                if (viewedIds.indexOf(key) !== -1) {
                    $row.addClass('viewed-ticket');
                } else {
                    $row.removeClass('viewed-ticket');
                }
            });
        }

        /* ========== 5. CSS-стили ========== */
        $('<style>')
            .text(
                'table.table tr.viewed-ticket > td { background-color: #fff3cd !important; }' +
                'table.table tr.viewed-ticket:hover > td { background-color: #ffe69c !important; }' +
                '.ignore-viewed-wrap { user-select: none; }'
            )
            .appendTo('head');

        /* ========== 6. Инициализация ========== */
        $(function () {
            ensureCheckbox();
            highlightViewedTickets();

            setInterval(ensureCheckbox, 1000);

            $(document).on('pjax:end', function () {
                ensureCheckbox();
                highlightViewedTickets();
            });
            $(document).ajaxComplete(function () {
                ensureCheckbox();
                highlightViewedTickets();
            });

            var observer = new MutationObserver(function () {
                ensureCheckbox();
                highlightViewedTickets();
            });
            observer.observe(document.body, { childList: true, subtree: true });
        });

        /* ========== 7. Отладка ========== */
        window.viewedDebug = {
            all: function () { return getViewedIds(); },
            has: function (id) { return isViewed(id); },
            add: function (id) {
                var ids = getViewedIds();
                var norm = normalizeId(id);
                if (ids.indexOf(norm) === -1) {
                    ids.push(norm);
                    saveViewedIds(ids);
                }
                return getViewedIds();
            },
            remove: function (id) {
                var ids = getViewedIds();
                var norm = normalizeId(id);
                var idx = ids.indexOf(norm);
                if (idx !== -1) { ids.splice(idx, 1); saveViewedIds(ids); }
                return getViewedIds();
            },
            clear: function () { saveViewedIds([]); return []; },
            raw: function () { return getCookie('viewedIds'); },
            findRow: function (id) { return findRowById(id); },
            current: function () { return { id: currentTicketId, wasViewed: currentTicketWasViewed }; },
            viewedRows: function () {
                return $('table.table tr.viewed-ticket').map(function () {
                    return normalizeId($(this).attr('data-key') || $(this).find('td').first().text());
                }).get();
            }
        };

        console.log('[viewed] Скрипт инициализирован на', location.href);
    });
})();
