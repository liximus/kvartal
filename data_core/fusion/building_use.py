"""Use evidence belonging to the actual footprint before estimating its style."""
from __future__ import annotations

import math
import re

from data_core.fusion.archetypes import classify_archetype, WORSHIP, RETAIL


_MALL = re.compile(r'\b(?:т[рк]?ц|трк|торгов(?:ый|о-развлекательный|о-досуговый)\s+'
                   r'(?:центр|комплекс|парк)|shopping (?:mall|cent(?:er|re)))\b', re.I)
_TEMPLE = re.compile(r'\b(храм|часовня|церковь|собор|мечеть|синагога|кост[её]л|'
                     r'church|chapel|cathedral|mosque|synagogue|temple)\b', re.I)
_HOUSING = {'apartments','residential','dormitory','house','detached','terrace','appartments'}
_GENERIC = {'yes','building','unknown','public','civic','historic','other',''}
_CENTRES = {'mall','shopping_centre','shopping_center','shopping_mall','department_store'}


def special_use(kind, tags, name=None):
    """Return a specialised use and evidence, or leave the normal pipeline alone.

    Only tags on the building itself are passed here. A shop or a prayer room
    represented by a node inside an apartment block is not its primary use.
    """
    kind = (kind or 'yes').lower()
    use = (tags.get('building:use') or '').lower()
    if kind in WORSHIP:
        return kind,'osm'
    if kind in _HOUSING or use in _HOUSING or any(
            tags.get(k) not in (None,'','no','0') for k in ('building:flats','addr:flats')):
        return None
    shop = (tags.get('shop') or '').lower()
    title = name or tags.get('name:ru') or tags.get('name') or ''
    match = _TEMPLE.search(title)
    if use in WORSHIP:
        return use,'osm'
    if (tags.get('amenity') == 'place_of_worship' or
            (kind in _GENERIC and match and not tags.get('office') and not shop
             and not tags.get('amenity') and not tags.get('tourism')
             and not re.search(r'\b(?:школа|музей|лавка|трапезная|гостиница)\b',title,re.I))):
        text = match[1].casefold() if match else ''
        subtype = {'собор':'cathedral','часовня':'chapel','мечеть':'mosque','синагога':'synagogue',
                   'церковь':'church','костёл':'church','костел':'church'}.get(text)
        if text in WORSHIP:
            subtype = text
        if 'храм-часовня' in title.casefold():
            subtype = 'chapel'
        if not subtype:
            subtype = {'muslim':'mosque','jewish':'synagogue','christian':'church'}.get(
                tags.get('religion'), 'place_of_worship')
        return subtype, 'osm' if tags.get('amenity')=='place_of_worship' else 'name'
    if kind in _CENTRES or shop in _CENTRES or use in _CENTRES:
        return 'mall','osm'
    if kind in _GENERIC | RETAIL | {'commercial'}:
        if _MALL.search(title):
            return 'mall','name'
        if shop in ('supermarket','hypermarket') or use == 'supermarket':
            return 'supermarket','osm'
        if use in RETAIL:
            return use,'osm'
        if kind == 'commercial' and tags.get('office') not in (None,'no','vacant'):
            return 'office','osm'
    return None


def worship_height(kind, area, floors):
    """Estimate the full silhouette only when there is no surveyed height."""
    scale = math.sqrt(max(1.,area))
    if kind in ('chapel','wayside_shrine','shrine'):
        return round(max(4.5,min(14.,scale*1.35)),2)
    return round(max(floors*5.2, min(43.,scale*(1.38 if kind=='cathedral' else 1.04))),2)


def apply_uses(tile, elements):
    """Repair old passports in memory, retaining surveyed heights and individual wings."""
    by_id = {'osm:'+e['type']+'/'+str(e['id']):e['tags'] for e in elements
             if e.get('tags') and e.get('type') in ('way','relation')}
    protected = set()
    for b in tile['buildings']:
        p = b['passport']
        if p.get('type_source') == 'local':
            continue
        tags = by_id.get((b.get('osm_id') or b['id']).split('#')[0],{})
        old = p.get('building_type')
        use = special_use(tags.get('building') or old, tags, b.get('name'))
        if use:
            kind,source = use
            if kind != old or source == 'osm':
                p.update(building_type=kind, type_source=source)
                p.pop('type_score',None)
        kind = p.get('building_type')
        if kind not in WORSHIP | RETAIL | {'commercial','office'}:
            continue
        if p.get('landmark') and not use:
            continue
        if kind in {'commercial','office'} and p.get('levels_source')=='inferred':
            tallest=max((s.get('levels') or 0 for s in b['sections'] if s.get('part_id')),default=0)
            if tallest>max(5,p.get('levels') or 0):
                p.update(levels=tallest,levels_source='parts')
        arch = classify_archetype(kind,p.get('series'),p.get('year'),p.get('levels'),p.get('wall_material'))
        p.update(arch_class=arch.arch_class,archetype=arch.id,balconies='none')
        if kind in WORSHIP:
            protected.add(b['id'])
            for key in ('religion','denomination'):
                if tags.get(key):
                    p[key]=tags[key]
        if tags.get('roof:shape'):
            p['mapped_roof'] = True
        for sec in b['sections']:
            part = by_id.get(sec.get('part_id'),{})
            if part.get('tower:type')=='bell_tower':
                sec['part_use']='bell_tower'
            elif part.get('building:part') in RETAIL | {'office','commercial','residential','apartments'}:
                sec['part_use']=part['building:part']
            if part.get('roof:shape'):
                sec['roof_shape'] = part['roof:shape']
            if part.get('building:material'):
                sec['material'] = part['building:material']
        if not p.get('mapped_roof') and kind != old and (kind in WORSHIP or kind=='mall'):
            p['roof_shape'] = arch.default_roof_shape
        if len(b['sections']) != 1 or p.get('osm_height_m'):
            continue
        s = b['sections'][0]
        if s.get('part_id') or s.get('osm_height_m') or s.get('base_m'):
            continue
        if kind in WORSHIP:
            s['height_m'] = worship_height(kind,b['area_m2'],p.get('levels') or 1)
        elif kind == 'mall':
            s['height_m'] = round((p.get('levels') or 1)*arch.floor_height_m,2)
    env = tile['environment']
    if protected:
        env['storefronts'] = [s for s in env.get('storefronts',()) if s.get('building_id') not in protected]
