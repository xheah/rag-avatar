"""Import Nathan's SVG and bind its three face controls in Rive."""

import argparse
from itertools import count
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

PROJECT = Path(__file__).resolve().parent
CONTROLS = {'mouthOpen': 0, 'mouthWidth': 0.65, 'eyeOpen': 1}
POSTER_HIDDEN = {'speech-mouth', 'left-closed', 'right-closed'}
PROPERTY_KEYS = {'scaleX': 16, 'scaleY': 17, 'opacity': 18}


def rig_art(root):
    ids = count(1000)

    def new_id():
        return f'0:{next(ids)}'

    artboard = root.find('Artboard')
    artwork = {item.get('name'): item for item in artboard.iter() if 'name' in item.attrib}
    model = ET.SubElement(root, 'ViewModel', name='Face controls', id=new_id(), defaultInstanceId=new_id())
    properties = {}
    for name in CONTROLS:
        prop = ET.SubElement(model, 'ViewModelPropertyNumber', name=name, id=new_id())
        properties[name] = prop.get('id')
    instance = ET.SubElement(model, 'ViewModelInstance', name='Neutral', exports='true', id=model.get('defaultInstanceId'))
    for name, value in CONTROLS.items():
        ET.SubElement(instance, 'ViewModelInstanceNumber', viewModelPropertyId=properties[name], propertyValue=str(value))

    def bind(layer, attribute, control, inputs, outputs):
        target = artwork[layer]
        low, high = inputs
        start, end = outputs
        fraction = min(1, max(0, (CONTROLS[control] - low) / (high - low)))
        target.set(attribute, f'{start + fraction * (end - start):.6g}')
        converter = ET.SubElement(root, 'DataConverterRangeMapper', id=new_id(), name=f'{layer} {attribute}',
                                  minInput=str(low), maxInput=str(high), minOutput=str(start), maxOutput=str(end),
                                  clampLower='true', clampUpper='true')
        ET.SubElement(target, 'DataBindContext', sourcePathIds=f'{model.get("id")}-{properties[control]}',
                      propertyKey=str(PROPERTY_KEYS[attribute]), converterId=converter.get('id'))

    for side in ('left', 'right'):
        bind(f'{side}-eye', 'scaleY', 'eyeOpen', (0, 1), (0, 1))
        bind(f'{side}-closed', 'opacity', 'eyeOpen', (0, 0.22), (1, 0))
    bind('speech-mouth', 'scaleY', 'mouthOpen', (0, 1), (0, 1))
    bind('speech-mouth', 'scaleX', 'mouthWidth', (0, 1), (0.43, 1.05))
    bind('rest-mouth', 'opacity', 'mouthOpen', (0, 0.12), (1, 0))
    bind('teeth', 'opacity', 'mouthWidth', (0.20, 0.72), (0.03, 1))

    # A single state keeps data binding active as the website streams face values.
    timeline = ET.SubElement(artboard, 'LinearAnimation', name='Face data', id=new_id(), duration='60', loopValue='loop')
    machine = ET.SubElement(artboard, 'StateMachine', name='Face', id=new_id())
    layer = ET.SubElement(machine, 'StateMachineLayer', name='Controls', id=new_id())
    entry = ET.SubElement(layer, 'EntryState')
    active = ET.SubElement(layer, 'AnimationState', id=new_id(), animationId=timeline.get('id'), x='220')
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
        ET.register_namespace('', 'http://www.w3.org/2000/svg')
        for item in artwork.iter():
            if item.get('id') in POSTER_HIDDEN:
                item.attrib.pop('opacity', None)
        artwork.write(source, encoding='utf-8')
        subprocess.run([args.rive, 'svg', str(source)], check=True)
        root = rig_art(ET.parse(source.with_suffix('.rml')).getroot())
    ET.indent(root, space='    ')
    (PROJECT / 'scene.rml').write_text(ET.tostring(root, encoding='unicode') + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
