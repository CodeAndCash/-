"""Ниши поиска: какие объекты искать в каждом источнике.

Номера 0–5 совпадают с прежней версией (5 — своя ниша), новые ниши идут дальше.
Для каждой ниши несколько запросов: теги OpenStreetMap, поиск по названию,
категории Geoapify и текстовые запросы Google (если он подключён)."""

from __future__ import annotations

import re
from functools import lru_cache

from .services import ADDITIONAL, OFFERS

CUSTOM = 5

# Ключи OSM, у которых бывают организации. Поиск по названию ограничен ими,
# чтобы не попадали улицы, остановки и прочие объекты с похожим названием.
BUSINESS_KEYS = "shop|amenity|craft|office|leisure|healthcare|tourism|club"

NICHES: dict[int, dict] = {
    0: {
        "title": "Барбершопы",
        "short": "Барбершоп",
        "osm": [
            '["shop"="barber"]',
            '["shop"="hairdresser"]["hairdresser"~"barber|men",i]',
            '["shop"="hairdresser"]["male"="yes"]',
        ],
        "name": "барбер|barber|мужская парикмахерская|barbershop",
        "geoapify": ["service.beauty.hairdresser"],
        "name_filter": r"барбер|barber|мужск|men|gentle|бород|beard",
        "google_ru": ["барбершоп", "мужская парикмахерская"],
        "google_en": ["barber shop", "barbershop"],
    },
    1: {
        "title": "Салоны красоты",
        "short": "Салон красоты",
        "osm": ['["shop"="beauty"]', '["shop"="hairdresser"]'],
        "name": "салон красоты|beauty salon|студия красоты|salon kosmetyczny|salon urody|kosmetikstudio|grožio salonas",
        "geoapify": ["service.beauty"],
        "google_ru": ["салон красоты", "парикмахерская"],
        "google_en": ["beauty salon", "hair salon"],
    },
    2: {
        "title": "Автосервисы",
        "short": "Автосервис",
        "osm": ['["shop"="car_repair"]', '["shop"="tyres"]', '["craft"="car_repair"]'],
        "name": "автосервис|шиномонтаж|автотехцентр|кузовн|car service|auto service|warsztat|serwis samochod|autowerkstatt|kfz|autoservisas",
        "geoapify": ["service.vehicle.repair", "commercial.vehicle"],
        "google_ru": ["автосервис", "шиномонтаж"],
        "google_en": ["car repair", "auto service"],
    },
    3: {
        "title": "Стоматологии",
        "short": "Стоматология",
        "osm": ['["amenity"="dentist"]', '["healthcare"="dentist"]'],
        "name": "стоматолог|dental|dentist|дентал|stomatolog|zahnarzt|odontolog|dantų",
        "geoapify": ["healthcare.dentist"],
        "google_ru": ["стоматология", "стоматологическая клиника"],
        "google_en": ["dentist", "dental clinic"],
    },
    4: {
        "title": "Фитнес и спортзалы",
        "short": "Фитнес",
        "osm": [
            '["leisure"="fitness_centre"]',
            '["leisure"="sports_centre"]["sport"~"fitness|yoga|crossfit|boxing|martial",i]',
            '["sport"="yoga"]["leisure"]',
        ],
        "name": "фитнес|fitness|тренажерн|тренажёрн|gym$|gym |йога|yoga|кроссфит|crossfit|siłownia|sporto klubas",
        "geoapify": ["sport.fitness", "activity.sport_club"],
        "google_ru": ["фитнес клуб", "тренажёрный зал"],
        "google_en": ["fitness club", "gym"],
    },
    6: {
        "title": "Маникюр и ногти",
        "short": "Маникюр",
        "osm": ['["shop"="beauty"]["beauty"~"nails",i]', '["shop"="nails"]'],
        "name": "маникюр|ногт|nail|нейл|paznokci|nagelstudio|manikiūr",
        "geoapify": ["service.beauty"],
        "name_filter": r"маникюр|ногт|nail|нейл|педикюр",
        "google_ru": ["студия маникюра", "ногтевая студия"],
        "google_en": ["nail salon", "manicure"],
    },
    7: {
        "title": "Кофейни и кафе",
        "short": "Кафе",
        "osm": ['["amenity"="cafe"]'],
        "name": "кофейн|coffee|кафе|kawiarnia|kavinė",
        "geoapify": ["catering.cafe"],
        "google_ru": ["кофейня", "кафе"],
        "google_en": ["coffee shop", "cafe"],
    },
    8: {
        "title": "Рестораны",
        "short": "Ресторан",
        "osm": ['["amenity"="restaurant"]'],
        "name": "ресторан|restaurant|бистро|bistro|траттория|trattoria|restauracja|restoranas",
        "geoapify": ["catering.restaurant"],
        "google_ru": ["ресторан"],
        "google_en": ["restaurant"],
    },
    9: {
        "title": "Ветклиники",
        "short": "Ветклиника",
        "osm": ['["amenity"="veterinary"]', '["healthcare"="veterinary"]'],
        "name": "ветеринар|ветклиник|ветцентр|ветврач|зоовет|vet clinic|veterinar|weterynar|tierarzt|tierklinik",
        "geoapify": ["pet.veterinary"],
        "google_ru": ["ветеринарная клиника"],
        "google_en": ["veterinary clinic"],
    },
    10: {
        "title": "Языковые и детские школы",
        "short": "Школа",
        "osm": [
            '["amenity"="language_school"]',
            '["amenity"="prep_school"]',
            '["amenity"="music_school"]',
            '["amenity"="dancing_school"]',
        ],
        "name": "английск|языков|english|школа танц|детский центр|развивающ|лингв|szkoła językowa|sprachschule|kalbų mokykla",
        "geoapify": ["education.language_school", "education.music_school", "education.dancing_school"],
        "google_ru": ["школа английского языка", "детский развивающий центр"],
        "google_en": ["language school", "kids learning center"],
    },
}


# ---- Дополнительные ниши (версия 4): всего 35 ниш ----
_MORE = [
    (11, "Массаж и SPA", "Массаж", ['["shop"="massage"]', '["leisure"="spa"]', '["amenity"="spa"]'],
     "массаж|спа-|спа |спа$|spa |spa$|massage|masaż|masažas", ["service.beauty.massage", "service.beauty.spa"],
     ["массажный салон", "спа салон"], ["massage salon", "spa"]),
    (12, "Косметология", "Косметология", ['["shop"="beauty"]["beauty"~"cosmetics|skin|face",i]', '["healthcare"="clinic"]["healthcare:speciality"~"cosmetology|dermatology",i]'],
     "косметолог|cosmetolog|эстетической медицин|skin clinic|kosmetolog", ["service.beauty"],
     ["косметология", "косметологический кабинет"], ["cosmetology clinic", "aesthetic clinic"]),
    (13, "Тату-салоны", "Тату", ['["shop"="tattoo"]'],
     "тату|tattoo|татуир|tatuaż|tätowier", ["service.beauty"],
     ["тату салон"], ["tattoo studio"]),
    (14, "Парикмахерские", "Парикмахерская", ['["shop"="hairdresser"]'],
     "парикмахер|hair studio|hairdresser|fryzjer|friseur|kirpykla", ["service.beauty.hairdresser"],
     ["парикмахерская"], ["hairdresser"]),
    (15, "Медицинские центры", "Медцентр", ['["amenity"="clinic"]', '["healthcare"="clinic"]', '["amenity"="doctors"]'],
     "медицинский центр|медцентр|клиника|medical center|clinic|przychodnia|klinika", ["healthcare.clinic_or_praxis"],
     ["медицинский центр", "частная клиника"], ["medical center", "private clinic"]),
    (16, "Танцевальные студии", "Танцы", ['["amenity"="dancing_school"]', '["leisure"="dance"]'],
     "танцев|танца|танцы|dance|хореограф|szkoła tańca|tanzschule|šokių", [],
     ["студия танцев"], ["dance studio"]),
    (17, "Бани и сауны", "Баня", ['["leisure"="sauna"]', '["amenity"="public_bath"]'],
     "баня|бани|сауна|sauna|hamam|хамам|łaźnia|pirtis", [],
     ["баня", "сауна"], ["sauna", "bathhouse"]),
    (18, "Гостиницы и хостелы", "Гостиница", ['["tourism"="hotel"]', '["tourism"="hostel"]', '["tourism"="guest_house"]'],
     "гостиниц|отель|хостел|hotel|hostel|гостевой дом|hotel|nakvynė", ["accommodation.hotel", "accommodation.hostel", "accommodation.guest_house"],
     ["гостиница", "хостел"], ["hotel", "hostel"]),
    (19, "Пекарни и кондитерские", "Пекарня", ['["shop"="bakery"]', '["shop"="confectionery"]', '["shop"="pastry"]'],
     "пекарн|кондитер|bakery|cake|торты|piekarnia|cukiernia|bäckerei|konditorei|kepykla", ["commercial.food_and_drink.bakery", "commercial.food_and_drink.confectionery"],
     ["пекарня", "кондитерская"], ["bakery", "pastry shop"]),
    (20, "Пиццерии и суши", "Пиццерия", ['["amenity"~"fast_food|restaurant"]["cuisine"~"pizza|sushi|japanese",i]'],
     "пицц|суши|роллы|pizza|sushi|pizzeria", ["catering.restaurant.pizza", "catering.fast_food.pizza", "catering.restaurant.sushi"],
     ["пиццерия", "доставка суши"], ["pizzeria", "sushi delivery"]),
    (21, "Цветочные магазины", "Цветы", ['["shop"="florist"]'],
     "цветы|цветоч|флорист|букет|flower|florist|kwiaciarnia|blumen|gėlės", ["commercial.florist"],
     ["цветочный магазин", "доставка цветов"], ["florist", "flower shop"]),
    (22, "Фотостудии", "Фотостудия", ['["craft"="photographer"]', '["shop"="photo"]'],
     "фотостуди|фотограф|photo studio|photographer|studio fotograficzne|fotostudio", [],
     ["фотостудия"], ["photo studio"]),
    (23, "Юристы", "Юрист", ['["office"="lawyer"]', '["office"="notary"]'],
     "юрист|юридическ|адвокат|нотариус|lawyer|law firm|kancelaria|rechtsanwalt|advokat", [],
     ["юридические услуги", "адвокат"], ["law firm", "lawyer"]),
    (24, "Бухгалтерия", "Бухгалтерия", ['["office"="accountant"]', '["office"="tax_advisor"]'],
     "бухгалтер|accounting|accountant|biuro rachunkowe|steuerberater|buhalter", [],
     ["бухгалтерские услуги"], ["accounting services"]),
    (25, "Агентства недвижимости", "Недвижимость", ['["office"="estate_agent"]'],
     "агентство недвижимост|агентство недвижимости|риелтор|риэлтор|real estate|realty|biuro nieruchomości|immobilienmakler|nekilnojamojo turto agentūra", [],
     ["агентство недвижимости"], ["real estate agency"]),
    (26, "Ремонт и строительство", "Ремонт", ['["craft"~"builder|carpenter|plumber|electrician|tiler|painter|plasterer|roofer|window_construction"]', '["office"="construction_company"]'],
     "ремонт квартир|строительн|отделк|сантехник|электрик|окна|кровл|remont|budow|renovation|bauunternehmen", [],
     ["ремонт квартир", "строительная компания"], ["renovation company", "construction company"]),
    (27, "Мебель на заказ", "Мебель", ['["shop"="furniture"]', '["shop"="kitchen"]', '["craft"="carpenter"]'],
     "мебел|кухни на заказ|шкаф|furniture|meble|möbel|baldai", ["commercial.furniture_and_interior.furniture"],
     ["мебель на заказ", "кухни на заказ"], ["custom furniture", "kitchen furniture"]),
    (28, "Автомойки и детейлинг", "Автомойка", ['["amenity"="car_wash"]', '["shop"="car"]["service"~"detailing",i]'],
     "автомойк|мойка|детейлинг|car wash|detailing|myjnia|autowäsche|plovykla", ["service.vehicle.car_wash"],
     ["автомойка", "детейлинг"], ["car wash", "car detailing"]),
    (29, "Автошколы", "Автошкола", ['["amenity"="driving_school"]'],
     "автошкол|driving school|szkoła jazdy|fahrschule|vairavimo", ["education.driving_school"],
     ["автошкола"], ["driving school"]),
    (30, "Детские центры", "Детский центр", ['["amenity"="kindergarten"]["operator:type"!="public"]["name"~"[Чч]астн|[Рр]азвива|[Цц]ентр|[Кк]луб|[Mm]ontessori",i]', '["amenity"="childcare"]'],
     "детский центр|развивающ|детский клуб|монтессори|montessori|kids club|детский сад", ["childcare.kindergarten"],
     ["детский развивающий центр", "частный детский сад"], ["kids center", "private kindergarten"]),
    (31, "Зоомагазины и груминг", "Зоотовары", ['["shop"="pet"]', '["shop"="pet_grooming"]'],
     "зоомагазин|зоотовар|груминг|grooming|pet shop|zoo|sklep zoologiczny|tierbedarf", ["commercial.pet"],
     ["зоомагазин", "груминг"], ["pet shop", "pet grooming"]),
    (32, "Магазины одежды", "Одежда", ['["shop"="clothes"]', '["shop"="boutique"]', '["shop"="shoes"]'],
     "одежд|бутик|шоурум|showroom|boutique|clothes|odzież|modehaus|drabužiai", ["commercial.clothing"],
     ["магазин одежды", "шоурум"], ["clothing store", "boutique"]),
    (33, "Ремонт телефонов и техники", "Ремонт техники", ['["craft"="electronics_repair"]', '["shop"="mobile_phone"]["repair"]', '["shop"="computer"]["repair"]', '["service:electronics:repair"="yes"]'],
     "ремонт телефон|ремонт техники|сервисный центр|ремонт ноутбук|phone repair|serwis telefon|handy reparatur|telefonų taisymas", [],
     ["ремонт телефонов", "сервисный центр"], ["phone repair", "electronics repair"]),
    (34, "Химчистки и прачечные", "Химчистка", ['["shop"="dry_cleaning"]', '["shop"="laundry"]'],
     "химчистк|прачечн|dry cleaning|laundry|pralnia|reinigung|valykla", ["service.cleaning.dry_cleaning", "service.cleaning.laundry"],
     ["химчистка", "прачечная"], ["dry cleaning", "laundry"]),
    (35, "Ювелирные мастерские", "Ювелирка", ['["shop"="jewelry"]', '["craft"="jeweller"]'],
     "ювелир|jewel|złotnik|juwelier|juvelyr", ["commercial.jewelry"],
     ["ювелирная мастерская"], ["jewelry store"]),
]
for _id, _title, _short, _osm, _name, _geo, _gru, _gen in _MORE:
    NICHES[_id] = {"title": _title, "short": _short, "osm": _osm, "name": _name,
                   "geoapify": _geo, "google_ru": _gru, "google_en": _gen}

# От самых популярных к редким: так они идут в списке выбора.
ORDER = [0, 1, 6, 2, 3, 4, 7, 8, 11, 12, 15, 20, 19, 21, 28, 26, 25, 23, 9, 10,
         30, 16, 13, 14, 18, 17, 22, 24, 27, 29, 31, 32, 33, 34, 35]


NICHES.update(ADDITIONAL)
ORDER.extend(ADDITIONAL)


def get(niche: int) -> dict:
    return NICHES.get(niche, NICHES[0])


def title(niche: int, custom: str = "") -> str:
    if niche == CUSTOM:
        return (custom or "Своя ниша").strip()[:80]
    return get(niche)["title"]


def valid(niche: int) -> bool:
    return niche == CUSTOM or niche in NICHES


def public_list() -> list[dict]:
    items = [{"id": key, "title": NICHES[key]["title"], "short": NICHES[key]["short"], **OFFERS[key]} for key in ORDER]
    items.append({"id": CUSTOM, "title": "Своя ниша", "short": "Своя", **OFFERS[CUSTOM]})
    return items


# Category labels vary between countries and directories. Use the same intent
# for a custom query and a preset without sending raw regular expressions.
ALIASES = {
    0: "барбер|барбершоп|barber shop|barbers|barberia|barbearia|barbier|barbería",
    1: "салон красоты|студия красоты|beauty shop|hairdresser|hairdressing salon|beauty services|coiffure|fryzjer|peluquería|salão de beleza|friseur",
    2: "автосервис|сто|автомастерская|auto repair|car repair service|garage automobile|taller mecánico|autowerkstatt|warsztat samochodowy",
    3: "стоматология|стоматолог|dental clinic|dental care|dentist office|dentista|dentiste|zahnarzt|clínica dental",
    4: "спортзал|фитнес|фитнес клуб|gym|health club|fitness centre|fitnessstudio|gimnasio|siłownia",
    6: "маникюр|ногтевая студия|nail salon|nails|nail spa|nagelstudio|onglerie",
    7: "кафе|кофейня|кофе|кофейни|coffee shop|caffè|cafeteria|cafetería|kaffeehaus|kawiarnia",
    8: "ресторан|restaurante|ristorante|restauracja|bistro|gaststätte",
    9: "ветклиника|ветеринар|veterinary clinic|veterinary services|veterinario|tierarzt",
    10: "языковая школа|language schools|language centre|sprachschule|école de langues",
    11: "массаж|спа|massage therapist|day spa|massage therapy",
    12: "косметолог|aesthetic medicine|skin care|medical spa|skin care clinic",
    13: "тату|тату салон|tattoo parlour|tattoo parlor|tattoo shop|tattoo and piercing",
    14: "парикмахерская|hair salon|hairdresser|hairstylist|fryzjer|friseur|coiffeur",
    15: "медцентр|клиника|medical centre|medical clinic|physician|arztpraxis",
    16: "танцы|школа танцев|dance school|dance studio|tanzschule",
    17: "баня|сауна|sauna|bath house|hammam",
    18: "отель|гостиница|хостел|bed and breakfast|motel|inn|pension|albergo",
    19: "пекарня|кондитерская|cake shop|boulangerie|bäckerei|piekarnia|pastelería",
    20: "пиццерия|суши|pizza restaurant|pizza place|sushi restaurant|pizzeria",
    21: "цветы|цветочный магазин|flower shop|florist shop|floristería|fleuriste|kwiaciarnia",
    22: "фотограф|фотостудия|photographer|photography studio|photo studio|fotograf",
    23: "юрист|адвокат|attorney|lawyer|legal services|solicitor|rechtsanwalt|abogado",
    24: "бухгалтер|accountant|accounting firm|tax preparation|bookkeeping",
    25: "риелтор|риэлтор|агентство недвижимости|estate agent|real estate agent|realtor|immobilienmakler",
    26: "строительство|general contractor|building contractor|construction services|renovation",
    27: "мебель|столяр|cabinet maker|carpenter|furniture maker|bespoke furniture",
    28: "автомойка|детейлинг|car detailing|auto detailing|car wash|autowäsche",
    29: "автошкола|driving instructor|fahrschule|autoescuela",
    30: "детский центр|day care|child care|nursery school|preschool",
    31: "груминг|зоомагазин|pet groomer|dog grooming|pet supplies",
    32: "магазин одежды|clothing store|fashion boutique|clothing shop|boutique",
    33: "ремонт телефонов|mobile phone repair|electronics repair|computer repair|cell phone repair",
    34: "прачечная|химчистка|laundromat|laundry service|dry cleaners|laverie",
    35: "ювелир|jeweller|jewelry repair|jewellery shop|goldsmith",
    36: "керамика|гончарная студия|pottery|ceramics|pottery classes|keramik",
    37: "скалодром|climbing center|climbing centre|bouldering gym|kletterhalle",
    38: "прокат каяков|прокат сапов|canoeing and kayaking|kayaking|sup hire",
    39: "глэмпинг|кемпинг|camping|camping site|campingplatz|camping ground",
    40: "зоогостиница|передержка|pet hotel|dog daycare|dog kennel|boarding kennels",
    41: "коворкинг|co working space|coworking center|shared workspace",
    42: "веломастерская|ремонт велосипедов|cycle repair|bicycle service",
    43: "велопрокат|bicycle hire|bike hire|bike rentals",
    44: "переплетная мастерская|book binding|bindery",
    45: "ателье|пошив одежды|seamstress|tailoring|alterations|schneiderei",
    46: "реставрация мебели|перетяжка мебели|furniture repair|upholstery shop",
    47: "обжарка кофе|coffee roasting|coffee roasters|roastery",
    48: "квест|квест комната|escape room center|escape rooms",
    49: "ремонт обуви|shoe repair shop|schuhmacher",
    50: "типография|печать|digital printing|printing company|copy shop",
    51: "звукозапись|студия звукозаписи|sound recording studio|music studio",
    52: "репетиционная база|rehearsal space|band rehearsal",
    53: "конный клуб|horse riding|riding school|equestrian centre|stables",
    54: "школа серфинга|surfing lessons|surfing instructor",
    55: "дайвинг|diving center|dive centre|scuba diving|diving school",
    56: "падел|padel tennis|padel courts",
    57: "питомник растений|садовый центр|nurseries and gardening|gartencenter",
    58: "переезды|грузчики|moving service|moving and storage|removal company",
    59: "склад самообслуживания|self storage facility|storage units",
    60: "ремонт часов|watch repair shop|clock repair",
    61: "багетная мастерская|framing shop|picture frames",
    62: "видеограф|видеосъемка|video production service|videography",
    63: "кинолог|дрессировка собак|dog training school|pet training",
    64: "экскурсии|гид|tour operator|guided tours|tour guides",
    65: "прокат костюмов|costume hire|costume shop",
    66: "музыкальная школа|music teacher|music instructor|musikschule",
    67: "стекольная мастерская|glass shop|glass cutting",
    68: "фермерская лавка|farm store|farmers market|farmers' market",
    69: "прокат инструментов|equipment hire|tool rentals|tool rental service",
    70: "винодельня|wine producer|wine estate|weingut",
    71: "аренда декора|прокат декора|event hire|party rental|event equipment",
    72: "кулинарная студия|кулинарная школа|cooking class|cookery classes",
    73: "свадебная площадка|wedding reception venue|banquet hall",
    74: "настольные игры|board games|tabletop games|boardgame",
    75: "ремонт кофемашин|coffee equipment repair|espresso repair",
}

# Additional custom terms outside the preset catalogue, including OSM category tags.
EXTRA = [
    ("клининг|уборка|уборка квартир|house cleaning|cleaning service|cleaners", "office=cleaning"),
    ("шиномонтаж|шины|tyre shop|tire shop|tire service|tyres", "shop=tyres"),
    ("электрик|электромонтаж|electrician|electrical contractor", "craft=electrician"),
    ("сантехник|сантехника|plumber|plumbing service", "craft=plumber"),
    ("ремонт замков|замки|locksmith|key cutting", "craft=locksmith"),
    ("доставка еды|food delivery|meal delivery", ""),
    ("доставка|курьерская служба|courier service|courier", "office=courier"),
    ("йога|студия йоги|yoga|yoga studio", "sport=yoga"),
    ("пилатес|pilates|pilates studio", "sport=pilates"),
    ("автопрокат|прокат авто|аренда авто|car rental|car hire", "amenity=car_rental"),
    ("автосалон|car dealership|car dealer", "shop=car"),
    ("автозапчасти|auto parts|car parts", "shop=car_parts"),
    ("бар|cocktail bar|bar", "amenity=bar"),
    ("паб|pub|irish pub", "amenity=pub"),
    ("кальянная|hookah bar|shisha lounge", "amenity=hookah_lounge"),
    ("оптика|оптик|optician|optical shop", "shop=optician"),
    ("веломагазин|bike shop|bicycle store", "shop=bicycle"),
    ("турагентство|турфирма|travel agency|travel agent", "shop=travel_agency"),
    ("частный детский сад|детский сад|kindergarten|childcare", "amenity=kindergarten"),
    ("мороженое|ice cream|gelato|ice cream shop", "amenity=ice_cream"),
    ("шаурма|кебаб|kebab|shawarma", "cuisine=kebab"),
    ("бассейн|swimming pool", "leisure=swimming_pool"),
    ("логопед|speech therapist|speech therapy", "healthcare=speech_therapist"),
    ("психолог|psychologist|psychotherapist|counselling", "healthcare=psychotherapist"),
    ("физиотерапия|физиотерапевт|physiotherapy|physiotherapist", "healthcare=physiotherapist"),
    ("хиропрактик|chiropractor|chiropractic", "healthcare=chiropractor"),
    ("ремонт компьютеров|computer repair|pc repair", "craft=computer_repair"),
    ("суши бар|sushi|sushi bar", "cuisine=sushi"),
    ("тренер|персональный тренер|personal trainer|personal training", ""),
    ("свадебный фотограф|wedding photographer|wedding photography", ""),
    ("маркетинг|рекламное агентство|marketing agency|advertising agency", "office=advertising_agency"),
    ("страхование|страховой агент|insurance agency|insurance broker", "office=insurance"),
    ("организация праздников|event planner|event management|event planning", ""),
]


def plain(text):
    return " ".join(re.sub(r"[\W_]+", " ", text.casefold().replace("ё", "е")).split())


def labels(niche):
    spec = get(niche)
    return list(dict.fromkeys([*ALIASES.get(niche, "").split("|"), *spec["google_en"], *spec["google_ru"]]))


@lru_cache(maxsize=256)
def custom_terms(text):
    """Expand only exact catalogue matches. Keep free-form alternatives literal."""
    words, tags = [], []
    for part in re.split(r"[,;|\n]", text)[:5]:
        q = plain(part)
        if not q:
            continue
        words.append(q)
        for group, tag in EXTRA:
            if q in group.split("|"):
                words.extend(group.split("|"))
                if tag:
                    key, value = tag.split("=")
                    tags.append(f'["{key}"="{value}"]')
                break
        else:
            for i in ORDER:
                spec = get(i)
                terms = labels(i)
                if q in {plain(v) for v in [*terms, spec["title"], spec["short"]]}:
                    words.extend(terms)
                    tags.extend(spec["osm"])
                    break
    return tuple(dict.fromkeys(plain(w) for w in words if plain(w)))[:32], tuple(dict.fromkeys(tags))[:12]
