"""User-facing search diagnostics. Store only counts, filter settings and short text."""
from . import niches


def build(request, stats, found, *, contested=0, error=""):
    if found >= request.count and not error:
        return {}
    s = dict(stats)
    s["taken"] = s.get("taken", 0) + contested
    mode = request.flt
    pool = s.get("pool", 0)
    facts = []
    actions = []
    settings = request.model_dump(exclude={"count"})
    settings["country"] = request.country.upper()
    settings["city"] = request.city.strip()
    if request.niche != niches.CUSTOM:
        settings["custom"] = ""

    def fact(key, title):
        if s.get(key):
            facts.append([title, s[key]])

    def suggest(key):
        if key not in actions:
            actions.append(key)

    if error:
        message = error
        suggest("city" if "город" in error.lower() else "retry")
    elif not pool:
        message = "В выбранной зоне каталоги не вернули карточек по этой нише. Попробуйте соседний город или другое название услуги."
        suggest("niche")
    else:
        fact("website", "Сайт указан в каталоге")
        fact("signal", "Есть признаки сайта или спорная ссылка")
        fact("no_site", "Нет ссылки для проверки сайта")
        fact("healthy", "У сайта нет явных замечаний")
        fact("has_bot", "Найдена ссылка на бота")
        fact("single", "Только один источник")
        fact("no_phone", "Нет подходящего телефона")
        fact("no_profile", "Нет подходящего профиля")
        fact("unverified", "Профиль не удалось подтвердить")
        fact("no_contact", "Нет контакта для связи")
        fact("taken", "Уже выданы или исключены")
        fact("unknown", "Проверка не дала ответа")
        fact("incomplete", "Проверка прервалась")
        fact("duplicates", "Объединены повторные карточки")
        eligible_actions = []
        if request.require_social and s.get("unverified"):
            eligible_actions.append(("listed", "Часть соцсетей не удалось открыть автоматически. Выберите «С профилем», чтобы проверить ссылки вручную."))
        if request.require_phone and s.get("no_phone"):
            eligible_actions.append(("phone", "У части компаний нет телефона. Снимите это условие, чтобы искать и по другим контактам."))
        if (request.require_profile or request.require_social) and s.get("no_profile"):
            eligible_actions.append(("contacts", "Не у всех компаний есть ссылки на профили. Разрешите другие способы связи."))
        if not request.include_single and s.get("single"):
            eligible_actions.append(("single", "Часть компаний есть только в одном каталоге. Можно включить их с отметкой для ручной проверки."))
        if mode == "none" and s.get("website"):
            text = ("В выборке есть сайты с замечаниями. Переключитесь на «Слабый сайт», чтобы найти компании для доработки."
                    if s.get("weak") else "У части компаний указан сайт. Попробуйте «Слабый сайт» для поиска заказов на доработку.")
            eligible_actions.append(("weak", text))
        if mode == "weak" and s.get("no_site"):
            eligible_actions.append(("none", "В части карточек нет ссылки на сайт. Переключитесь на «Без сайта», чтобы проверить эти компании."))
        if mode == "bot" and s.get("has_bot"):
            eligible_actions.append(("none", "Найдены ссылки на ботов. Можно проверить спрос на сайты или выбрать другой город."))
        if eligible_actions:
            message = eligible_actions[0][1]
            for key, _ in eligible_actions[:2]:
                suggest(key)
        elif s["taken"]:
            message = "Часть компаний уже выдана или исключена. Проверьте своих клиентов и архив либо смените город."
            suggest("clients")
        elif s.get("signal"):
            message = "Есть косвенные признаки сайта. Такие компании исключены из выдачи. Попробуйте другой город."
        elif s.get("healthy"):
            message = "На части страниц нет явных замечаний. Выберите другую нишу или город."
            suggest("niche")
        elif s.get("unknown") or s.get("incomplete"):
            message = "Часть проверок не завершилась. Повторите поиск позже или измените город."
            suggest("retry")
        elif s.get("no_contact"):
            message = "Компании нашлись, но в части карточек нет контактов для связи. Попробуйте другую нишу или город."
            suggest("niche")
        else:
            message = "В этой зоне есть компании, но для полной выдачи не хватило совпадений. Измените условия или город."
            suggest("niche")

    suggest("city")
    if len(actions) == 1:
        suggest("niche")
    notes = []
    if s.get("sampled"):
        sample = f"Выборочная проверка сайтов · всего {s['sampled']}, с замечаниями {s.get('weak', 0)}"
        if s.get("broken"):
            sample += f", не открылись {s['broken']}"
        if s.get("sample_unknown"):
            sample += f", без ответа {s['sample_unknown']}"
        notes.append(sample + ".")
    if s.get("failures") and not error:
        notes.append("Часть каталогов не ответила. Выдача может быть неполной.")
    if s.get("limited") or s.get("truncated"):
        notes.append("Проверили только часть кандидатов.")
    if s.get("widened"):
        notes.append("Поиск охватил также окрестности.")
    return {"found": found, "requested": request.count, "pool": pool, "message": message,
            "facts": facts, "actions": actions, "notes": notes, "filters": settings,
            "niche": niches.title(request.niche, request.custom)}
