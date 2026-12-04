"""Import Nathan's SVG and bind the facial paths and shoulders in Rive."""

import argparse
from itertools import count
from math import isclose, pi, remainder, tau
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

PROJECT = Path(__file__).resolve().parent
SVG = '{http://www.w3.org/2000/svg}'
CONTROLS = {'mouthOpen': 0, 'mouthWidth': 0.65, 'eyeOpen': 1, 'breath': 0}
TRANSFORM_KEYS = {'y': 14, 'scaleX': 16, 'scaleY': 17}
VERTEX_KEYS = {'x': 24, 'y': 25, 'inRotation': 84, 'inDistance': 85,
               'outRotation': 86, 'outDistance': 87}
CLIPS = {'left-iris': 'left-sclera', 'right-iris': 'right-sclera',
         'mouth-interior': 'mouth-aperture'}


def rig_art(root):
    ids = count(2000)

    def new_id():
        return f'0:{next(ids)}'

    artboard = root.find('Artboard')
    poses = artboard.find("./Node[@name='rig-poses']")
    artboard.remove(poses)
    pose_shapes = {item.get('name'): item for item in poses}
    artwork = {item.get('name'): item for item in artboard.iter() if 'name' in item.attrib}

    # Keep the artboard, original view-model properties and state machine IDs
    # stable so apps and the linked Editor file can refer to the same controls.
    model = ET.SubElement(root, 'ViewModel', name='Face controls', id='0:1000', defaultInstanceId='0:1001')
    property_ids = ('0:1002', '0:1003', '0:1004', new_id())
    properties = dict(zip(CONTROLS, property_ids, strict=True))
    for name, prop_id in properties.items():
        ET.SubElement(model, 'ViewModelPropertyNumber', name=name, id=prop_id)
    instance = ET.SubElement(model, 'ViewModelInstance', name='Neutral', exports='true', id='0:1001')
    for name, value in CONTROLS.items():
        ET.SubElement(instance, 'ViewModelInstanceNumber', viewModelPropertyId=properties[name], propertyValue=str(value))

    def bind(target, label, attribute, key, control, minimum, maximum):
        if isclose(minimum, maximum, abs_tol=0.0003):
            return
        target.set(attribute, f'{minimum + CONTROLS[control] * (maximum - minimum):.8g}')
        converter = ET.SubElement(root, 'DataConverterRangeMapper', id=new_id(), name=f'{label} {attribute}',
                                  minInput='0', maxInput='1', minOutput=f'{minimum:.8g}', maxOutput=f'{maximum:.8g}',
                                  clampLower='true', clampUpper='true')
        ET.SubElement(target, 'DataBindContext', sourcePathIds=f'{model.get("id")}-{properties[control]}',
                      propertyKey=str(key), converterId=converter.get('id'))

    def bind_transform(name, attribute, control, minimum, maximum):
        bind(artwork[name], name, attribute, TRANSFORM_KEYS[attribute], control, minimum, maximum)

    def detach_handles(vertex):
        # The SVG importer may infer a shared tangent for either pose. Give
        # both ends independent handles before interpolating between them.
        if vertex.tag == 'CubicDetachedVertex':
            return
        if vertex.tag not in ('CubicAsymmetricVertex', 'CubicMirroredVertex'):
            raise ValueError(f'Expected a cubic vertex, found {vertex.tag}')
        rotation = float(vertex.attrib.pop('rotation', 0))
        distance = vertex.attrib.pop('distance', None)
        if distance is not None:
            vertex.attrib.update(inDistance=distance, outDistance=distance)
        vertex.tag = 'CubicDetachedVertex'
        vertex.attrib.update(inRotation=f'{rotation + pi:.8g}', outRotation=str(rotation))

    def morph_path(name, pose_name, control, pose_is_open):
        shape = artwork[name]
        pose = pose_shapes[pose_name]
        vertices = list(shape.find('PointsPath'))
        pose_vertices = list(pose.find('PointsPath'))
        offset = {axis: float(pose.get(axis, 0)) - float(shape.get(axis, 0)) for axis in ('x', 'y')}

        for index, (vertex, posed) in enumerate(zip(vertices, pose_vertices, strict=True), 1):
            detach_handles(vertex)
            detach_handles(posed)
            for attribute, key in VERTEX_KEYS.items():
                base = float(vertex.get(attribute, 0))
                alternate = float(posed.get(attribute, 0)) + offset.get(attribute, 0)
                if attribute.endswith('Rotation'):
                    # Interpolate Bézier tangents across the shortest angle.
                    alternate = base + remainder(alternate - base, tau)
                minimum, maximum = (base, alternate) if pose_is_open else (alternate, base)
                bind(vertex, f'{name} vertex {index}', attribute, key, control, minimum, maximum)

    # Reuse the painted aperture as the clip source. The irises and the
    # interior of the mouth stay inside the same contour that the user sees.
    for clipped, clip_source in CLIPS.items():
        source = artwork[clip_source]
        source.set('id', new_id())
        ET.SubElement(artwork[clipped], 'ClippingShape', name='Aperture', sourceId=source.get('id'))

    for side in ('left', 'right'):
        for part in ('sclera', 'lid'):
            name = f'{side}-{part}'
            morph_path(name, f'{name}-closed', 'eyeOpen', pose_is_open=False)

    for part in ('aperture', 'upper', 'lower', 'seam'):
        name = f'mouth-{part}'
        morph_path(name, f'{name}-open', 'mouthOpen', pose_is_open=True)
    morph_path('lip-light', 'lip-light-open', 'mouthOpen', pose_is_open=True)
    width_min = 0.52
    width_max = width_min + (1 - width_min) / CONTROLS['mouthWidth']
    bind_transform('Mouth', 'scaleX', 'mouthWidth', width_min, width_max)
    teeth_y = float(artwork['teeth'].get('y', 0))
    # Keep the upper teeth behind rounded lips and reveal their edge in F/V.
    bind_transform('teeth', 'y', 'mouthWidth', teeth_y - 6.3, teeth_y + 3.05)
    for name, travel in (('tongue', 13), ('lip-shadow', 14)):
        rest = float(artwork[name].get('y', 0))
        bind_transform(name, 'y', 'mouthOpen', rest, rest + travel)

    # A floor-anchored 1.6% stretch shifts only the clothes and shoulders.
    bind_transform('Breathing', 'scaleY', 'breath', 1, 1.016)

    # A single state keeps the data bindings active as the website streams values.
    ET.SubElement(artboard, 'LinearAnimation', name='Face data', id='0:1013', duration='60', loopValue='loop')
    machine = ET.SubElement(artboard, 'StateMachine', name='Face', id='0:1014')
    layer = ET.SubElement(machine, 'StateMachineLayer', name='Controls', id='0:1015')
    entry = ET.SubElement(layer, 'EntryState')
    active = ET.SubElement(layer, 'AnimationState', id='0:1016', animationId='0:1013', x='220')
    ET.SubElement(entry, 'StateTransition', stateToId=active.get('id'))
    ET.SubElement(layer, 'AnyState', x='220', y='-120')
    ET.SubElement(layer, 'ExitState', x='440', y='-120')
    artboard.attrib.update(name='Nathan', viewModelId=model.get('id'), defaultStateMachineId=machine.get('id'), clip='true')
    return root


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rive', default=shutil.which('rive') or str(Path.home() / '.rive/bin/rive'))
    args = parser.parse_args()
    with TemporaryDirectory(prefix='nathan-vector-') as temp:
        source = Path(temp) / 'nathan.svg'
        artwork = ET.parse(PROJECT / 'nathan.svg')
        ET.register_namespace('', SVG[1:-1])
        defs = artwork.find(f'{SVG}defs')
        poses = defs.find(f"{SVG}g[@id='rig-poses']")
        defs.remove(poses)
        artwork.getroot().append(poses)
        for item in artwork.iter():
            if item.get('id') in CLIPS:
                item.attrib.pop('clip-path')
        artwork.write(source, encoding='utf-8')
        subprocess.run([args.rive, 'svg', str(source)], check=True)
        root = rig_art(ET.parse(source.with_suffix('.rml')).getroot())
    ET.indent(root, space='    ')
    (PROJECT / 'scene.rml').write_text(ET.tostring(root, encoding='unicode') + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
