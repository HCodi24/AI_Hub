import {prepareStep,type AssemblyOptions} from "../src/lib/cad/merge-step.ts";
type Root=ReturnType<typeof prepareStep>["roots"][number][number];
// Reference output for the offline geometry tests.
export function mergeStep(files: Uint8Array[], assembly?: AssemblyOptions): Uint8Array<ArrayBuffer> {
  const {schema,sections,roots,offset}=prepareStep(files,assembly);
  if(assembly){
    sections.push(writeAssembly(assembly, roots, offset));
  }
  const header = [
    "ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('MutiS'),'2;1');",
    "FILE_NAME(" + literal((assembly?.name ?? "Assembly") + ".step") + ",'" + new Date().toISOString().slice(0, 19) + "',('MutiS'),('MutiS'),'MutiS','MutiS','');",
    "FILE_SCHEMA(('" + schema + "'));", "ENDSEC;", "DATA;",
  ];
  return new TextEncoder().encode([...header, ...sections, "ENDSEC;", "END-ISO-10303-21;", ""].join("\n"));
}
function literal(value: string) {
  return "'" + value.replace(/'/g, "''").replace(/[^\x20-\x7e]|\\/g, c =>
    "\\X2\\" + c.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase() + "\\X0\\") + "'";
}

function writeAssembly(options: AssemblyOptions, roots: Root[][], next: number) {
  const lines: string[] = [];
  const add = (value: string) => {
    if (next >= 2147483647) throw new Error("Quá nhiều thực thể STEP.");
    lines.push("#" + next + "=" + value + ";");
    return next++;
  };
  const { application, context } = roots[0][0];
  const origin = add("CARTESIAN_POINT('',(0.,0.,0.))");
  const z = add("DIRECTION('',(0.,0.,1.))");
  const x = add("DIRECTION('',(1.,0.,0.))");
  const axis = () => add("AXIS2_PLACEMENT_3D('',#" + origin + ",#" + z + ",#" + x + ")");
  const productContext = add("PRODUCT_CONTEXT('',#" + application + ",'mechanical')");
  const definitionContext = add("PRODUCT_DEFINITION_CONTEXT('part definition',#" + application + ",'design')");
  function parent(name: string, items: Root[]): Root {
    const label = literal(name);
    const item = add("PRODUCT(" + label + "," + label + ",'',(#" + productContext + "))");
    add("PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#" + item + "))");
    const formation = add("PRODUCT_DEFINITION_FORMATION('','',#" + item + ")");
    const product = add("PRODUCT_DEFINITION('design','',#" + formation + ",#" + definitionContext + ")");
    const shape = add("PRODUCT_DEFINITION_SHAPE('','',#" + product + ")");
    const base = axis();
    const placements = items.map(axis);
    const representation = add("SHAPE_REPRESENTATION('',(#" + [base, ...placements].join(",#") + "),#" + context + ")");
    add("SHAPE_DEFINITION_REPRESENTATION(#" + shape + ",#" + representation + ")");
    items.forEach((child, i) => {
      const usage = add("NEXT_ASSEMBLY_USAGE_OCCURRENCE('" + next + "','','',#" + product + ",#" + child.product + ",$)");
      const link = add("PRODUCT_DEFINITION_SHAPE('Placement','',#" + usage + ")");
      const transform = add("ITEM_DEFINED_TRANSFORMATION('','',#" + base + ",#" + placements[i] + ")");
      const relation = add("(REPRESENTATION_RELATIONSHIP('','',#" + child.representation + ",#" + representation + ") REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#" + transform + ") SHAPE_REPRESENTATION_RELATIONSHIP())");
      add("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#" + relation + ",#" + link + ")");
    });
    return { product, representation, context, application };
  }
  const groups = new Map<string, Root[]>();
  options.files.forEach((file, i) => {
    const key = file.group?.trim() ?? "";
    const list = groups.get(key) ?? [];
    list.push(parent(file.name, roots[i]));
    groups.set(key, list);
  });
  parent(options.name, Array.from(groups).flatMap(([key, items]) => key ? [parent(key, items)] : items));
  return lines.join("\n");
}
