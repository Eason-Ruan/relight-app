import type {TemplatePlacement} from '../../core/models/cylinderTemplate';

/** Keep source/member pairs aligned when a lamp is removed from an application. */
export function pruneTemplatePlacements(placements:readonly TemplatePlacement[], lightIds:readonly string[]):TemplatePlacement[]{
  const retained=new Set(lightIds);
  return placements.map(placement=>{
    const indices=placement.lightIds.flatMap((id,index)=>retained.has(id)?[index]:[]);
    return {...placement,lightIds:indices.map(index=>placement.lightIds[index]),
      ...(placement.sourceLightIds?{sourceLightIds:indices.map(index=>placement.sourceLightIds![index])}:{})};
  });
}
