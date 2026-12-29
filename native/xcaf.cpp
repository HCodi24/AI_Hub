// OCCT 8 no longer includes the TDF_LabelSequence alias via XCAFDoc_ShapeTool.
#include <TDF_LabelSequence.hxx>
#include "importer-utils.hpp"

// Route the vendored XCAF reader through the same mesher as MSCAD creation.
bool meshCadShape(TopoDS_Shape& shape, const ImportParams& params);
#define TriangulateShape meshCadShape
#include "importer-xcaf.cpp"
#undef TriangulateShape
