// Offline evaluation only. Both STEP files must already share a datum.
extern "C" bool mutis_step_delta(const char* a, size_t na, const char* b, size_t nb, double* out) noexcept {
    try {
        auto read = [](const char* data, size_t size) {
            std::istringstream input(std::string(data, size));
            STEPControl_Reader reader;
            if (reader.ReadStream("evaluation.step", input) != IFSelect_RetDone ||
                reader.TransferRoots() == 0) return TopoDS_Shape();
            return reader.OneShape();
        };
        auto reference = read(a, na), candidate = read(b, nb);
        auto volume = [](const TopoDS_Shape& s) {
            GProp_GProps props;
            BRepGProp::VolumeProperties(s,props,true);
            return std::abs(props.Mass());
        };
        if (reference.IsNull() || candidate.IsNull() ||
            !BRepCheck_Analyzer(reference).IsValid() || !BRepCheck_Analyzer(candidate).IsValid()) return false;
        BRepAlgoAPI_Common common(reference,candidate);
        if (!common.IsDone()) return false;
        double shared=volume(common.Shape());
        out[0]=volume(reference);
        out[1]=volume(candidate);
        if (!(out[0]>0 && out[1]>0 && shared<=std::min(out[0],out[1])+1e-5)) return false;
        out[2]=std::max(0.,out[0]-shared);
        out[3]=std::max(0.,out[1]-shared);
        return true;
    } catch (...) { return false; }
}

static bool meshPart(TopoDS_Shape& shape, const ImportParams& params) {
    double radius = HUGE_VAL;
    for (TopExp_Explorer it(shape, TopAbs_FACE); it.More(); it.Next()) {
        BRepAdaptor_Surface surface(TopoDS::Face(it.Current()));
        if (surface.GetType() == GeomAbs_Torus)
            radius = std::min(radius, surface.Torus().MinorRadius());
        else if (surface.GetType() == GeomAbs_Cylinder && surface.LastUParameter() - surface.FirstUParameter() < M_PI)
            radius = std::min(radius, surface.Cylinder().Radius());
    }
    if (!std::isfinite(radius)) return TriangulateShape(shape, params);

    // The chord tolerance must follow the fillet, even on a much larger part.
    Bnd_Box bounds;
    BRepBndLib::Add(shape, bounds, false);
    if (bounds.IsVoid()) return false;
    const auto extent = bounds.CornerMax().XYZ() - bounds.CornerMin().XYZ();
    const double usual = params.linearDeflectionType == ImportParams::LinearDeflectionType::AbsoluteValue
        ? params.linearDeflection : (extent.X() + extent.Y() + extent.Z()) / 3 * params.linearDeflection;
    IMeshTools_Parameters mesh;
    mesh.Deflection = std::max(Precision::Confusion(), std::min(usual, std::max(radius / 100, 0.005)));
    mesh.Angle = 0.28;
    mesh.AngleInterior = 0.45;
    // OCCT otherwise skips its interior error check on analytic surfaces such as tori.
    mesh.EnableControlSurfaceDeflectionAllSurfaces = true;
    return BRepMesh_IncrementalMesh(shape, mesh).IsDone();
}

bool meshCadShape(TopoDS_Shape& shape, const ImportParams& params) {
    // A small round on one solid must not refine every other part in the assembly.
    if (shape.ShapeType() != TopAbs_COMPOUND || TopExp_Explorer(shape, TopAbs_FACE, TopAbs_SOLID).More())
        return meshPart(shape, params);
    for (TopExp_Explorer it(shape, TopAbs_SOLID); it.More(); it.Next()) {
        auto solid = it.Current();
        if (!meshPart(solid, params)) return false;
    }
    return true;
}

// All shapes and streams are scoped to the call. Rust copies both buffers synchronously.
static bool makePart(const double* p,size_t count,TopoDS_Shape& shape,BuildFailure& failure,
                     std::vector<FitCut>* cuts=nullptr,std::vector<StepSolid>* solids=nullptr) {
        if (count < 8) return false;
        gp_Ax2 axes(gp_Pnt(p[4],p[5],p[6]), gp::DZ(), gp_Dir(cos(p[7]),sin(p[7]),0));
        switch (int(p[0])) {
            case -1: break;
            case 0: shape = BRepPrimAPI_MakeBox(axes,p[1],p[2],p[3]).Shape(); break;
            case 1: shape = BRepPrimAPI_MakeCylinder(axes,p[1],p[2]).Shape(); break;
            case 2: shape = BRepPrimAPI_MakeSphere(axes,p[1]).Shape(); break;
            case 3: shape = BRepPrimAPI_MakeCone(axes,p[1],0,p[2]).Shape(); break;
            default: return false;
        }
        if (!applyFeatures(shape,p+8,p+count,failure,cuts,solids) || shape.IsNull()) return false;
        // applyFeatures checks after every step: a second pass doubles the time of a perforated part.
        if (p+8==p+count && !BRepCheck_Analyzer(shape).IsValid()) return failure.fail("INVALID_SOLID");
        return true;
}
