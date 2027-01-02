#pragma once
#include <Geom_BezierCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <GeomConvert.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepOffsetAPI_MakePipe.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRep_Builder.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>
#include <Precision.hxx>
#include <cmath>
#include <BRep_Tool.hxx>
#include <BRepBndLib.hxx>
#include <BRepClass_FaceClassifier.hxx>
#include <BRepCheck_Wire.hxx>
#include <GeomConvert_ApproxCurve.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <ShapeFix_Face.hxx>
#include <TopoDS.hxx>
#include <algorithm>
#include <optional>
#include <vector>

namespace {
// Mirrors Rust's FailureLocation. One-based indices, zero means unknown.
struct FailureLocation {
    size_t step=0, sketch=0, stroke=0, contour=0, other=0;
    double gap=0;
    double material[3]={}, cutter[3]={};
    size_t hasNearest=0;
};
struct BuildFailure : FailureLocation {
    const char* code="UNKNOWN";
    bool fail(const char* reason) { code=reason; return false; }
};
struct ProfileError { const char* code; };

static double endpointGap(const TopoDS_Wire& wire, const TopoDS_Edge* edge=nullptr) {
    TopoDS_Vertex a,b;
    TopExp::Vertices(wire,a,b);
    if(a.IsNull() || b.IsNull()) return 0;
    const auto x=BRep_Tool::Pnt(a), y=BRep_Tool::Pnt(b);
    if(!edge) return x.Distance(y);
    TopoDS_Vertex c,d;
    TopExp::Vertices(*edge,c,d);
    if(c.IsNull() || d.IsNull()) return 0;
    const auto u=BRep_Tool::Pnt(c), v=BRep_Tool::Pnt(d);
    return std::min({x.Distance(u),x.Distance(v),y.Distance(u),y.Distance(v)});
}

// Same local basis as web/src/lib/cad/sketch.ts.
struct Profile {
    gp_Ax2 axes;
    TopoDS_Wire wire; // The first contour: the whole of a path or a loft section.
    std::vector<TopoDS_Wire> loops;
    std::vector<size_t> starts;
    Profile(const double*& p,const double* end,BuildFailure& failure,int revolveAxis=-1) {
        if (end-p<7) throw std::invalid_argument("plane");
        gp_Dir n(p[3],p[4],p[5]);
        axes=gp_Ax2(gp_Pnt(p[0],p[1],p[2]),n,std::hypot(p[3],p[4])<1e-8 ? gp::DX() : gp_Dir(-p[4],p[3],0));
        int count=int(p[6]);
        p+=7;
        if (count<1 || end-p<count*8) throw std::invalid_argument("profile");
        auto pt=[&](double x,double y) {
            return axes.Location().Translated(gp_Vec(axes.XDirection())*x+gp_Vec(axes.YDirection())*y);
        };
        std::optional<BRepBuilderAPI_MakeWire> w;
        // Individual lines/arcs can retrace a previous edge in either direction.
        // Generated rectangles, slots and polygons already have distinct edges.
        struct Segment { gp_Pnt start,mid,end; };
        std::vector<Segment> segments;
        auto checkSegment=[&](gp_Pnt start,gp_Pnt mid,gp_Pnt finish) {
            const auto same=[](const gp_Pnt& a,const gp_Pnt& b) {
                return a.IsEqual(b,Precision::Confusion());
            };
            for(const auto& s:segments)
                if(same(mid,s.mid) && ((same(start,s.start) && same(finish,s.end)) ||
                    (same(start,s.end) && same(finish,s.start))))
                    throw ProfileError{"DUPLICATE_EDGE"};
            segments.push_back({start,mid,finish});
        };
        auto add=[&](const TopoDS_Edge& e) {
            const auto previous=w ? w->Wire() : TopoDS_Wire();
            if(!w) w.emplace();
            w->Add(e);
            if(!w->IsDone()) {
                if(!previous.IsNull()) failure.gap=endpointGap(previous,&e);
                throw ProfileError{"DISCONNECTED_STROKE"};
            }
            if(w->Wire().Closed()) { loops.push_back(w->Wire()); w.reset(); }
        };
        auto line=[&](gp_Pnt a,gp_Pnt b){
            if(a.IsEqual(b,Precision::Confusion())) throw ProfileError{"ZERO_LENGTH"};
            add(BRepBuilderAPI_MakeEdge(a,b).Edge());
        };
        auto arc=[&](gp_Pnt a,gp_Pnt m,gp_Pnt b) {
            add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(a,m,b).Value()).Edge());
        };
        for(int k=0;k<count;k++,p+=8) {
            if(end-p<8) throw std::invalid_argument("stroke");
            if(!w) starts.push_back(k+1);
            failure.stroke=k+1;
            failure.contour=loops.size()+1;
            const auto a=pt(p[1],p[2]), b=pt(p[3],p[4]);
            const double dx=p[3]-p[1], dy=p[4]-p[2], r=std::hypot(dx,dy);
            auto polar=[&](double t){return pt(p[1]+dx*cos(t)-dy*sin(t),p[2]+dy*cos(t)+dx*sin(t));};
            int kind=int(p[0]);
            if(kind==1 && std::abs(p[7])>=2*3.141592653589793-1e-10) kind=2;
            switch(kind) {
                case 6: {
                    if(end-p<12) throw std::invalid_argument("bezier");
                    TColgp_Array1OfPnt poles(1,4);
                    poles(1)=a; poles(2)=pt(p[8],p[9]);
                    poles(3)=pt(p[10],p[11]); poles(4)=b;
                    Handle(Geom_BezierCurve) curve=new Geom_BezierCurve(poles);
                    add(BRepBuilderAPI_MakeEdge(curve).Edge());
                    p+=4;
                    break;
                }
                case 0:
                    checkSegment(a,gp_Pnt((a.XYZ()+b.XYZ())*0.5),b);
                    line(a,b); break;
                case 1: {
                    const auto mid=polar(p[7]/2),finish=polar(p[7]);
                    checkSegment(b,mid,finish);
                    if(revolveAxis>=0) {
                        const gp_Ax1 axis(axes.Location(),revolveAxis==0?axes.XDirection():axes.YDirection());
                        const gp_Lin lineOfRotation(axis);
                        // STEP readers can lose a circular meridian at a pole when its
                        // centre is slightly off-axis. Preserve the exact arc as a rational spline.
                        if(lineOfRotation.Distance(b)<=Precision::Confusion() ||
                           lineOfRotation.Distance(finish)<=Precision::Confusion()) {
                            auto curve=GC_MakeArcOfCircle(b,mid,finish).Value();
                            add(BRepBuilderAPI_MakeEdge(GeomConvert::CurveToBSplineCurve(curve)).Edge());
                            break;
                        }
                    }
                    arc(b,mid,finish);break;
                }
                case 2: add(BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(a,n,axes.XDirection()),r)).Edge());break;
                case 3: {
                    auto c=pt(p[3],p[2]),d=pt(p[1],p[4]);
                    line(a,c);line(c,b);line(b,d);line(d,a);break;
                }
                case 4: {
                    auto last=b;
                    for(int j=1;j<=int(p[6]);j++) {
                        auto next=j==int(p[6]) ? b : polar(2*3.141592653589793*j/p[6]);
                        line(last,next);last=next;
                    }
                    break;
                }
                case 5: {
                    gp_Vec along=gp_Vec(a,b)*(p[5]/(2*r)),side=gp_Vec(n).Crossed(along);
                    arc(a.Translated(side),a.Translated(-along),a.Translated(-side));
                    line(a.Translated(-side),b.Translated(-side));
                    arc(b.Translated(-side),b.Translated(along),b.Translated(side));
                    line(b.Translated(side),a.Translated(side));break;
                }
                default: throw std::invalid_argument("stroke");
            }
        }
        failure.stroke=0;
        if(w) {
            // Only a lone open chain is a path.
            if(!loops.empty()) { failure.gap=endpointGap(w->Wire()); throw ProfileError{"OPEN_PROFILE"}; }
            loops.push_back(w->Wire());
        }
        wire=loops.front();
        failure.contour=0;
    }
    // A contour inside another is a hole in it; contours apart from each other are separate faces.
    TopoDS_Shape face(BuildFailure& failure, std::vector<size_t>* regions=nullptr, bool* nested=nullptr, double grow=0.) const {
        const size_t n=loops.size();
        std::vector<Bnd_Box> boxes(n);
        std::vector<TopoDS_Face> disks(n);
        std::vector<std::pair<double,size_t>> order;
        for(size_t i=0;i<n;i++) {
            failure.contour=i+1;
            if(!loops[i].Closed()) { failure.gap=endpointGap(loops[i]); throw ProfileError{"OPEN_PROFILE"}; }
            disks[i]=BRepBuilderAPI_MakeFace(gp_Pln(axes),loops[i],true).Face();
            if(!BRepCheck_Analyzer(disks[i]).IsValid()) {
                TopoDS_Edge first,second;
                if(BRepCheck_Wire(loops[i]).SelfIntersect(disks[i],first,second)==BRepCheck_SelfIntersectingWire)
                    throw ProfileError{"SELF_INTERSECTION"};
                throw ProfileError{"INVALID_FACE"};
            }
            if(n==1 && !grow) {
                if(regions) regions->push_back(i);
                return disks[i];
            }
            BRepBndLib::Add(loops[i],boxes[i]);
            for(size_t j=0;j<i;j++)
                if(!boxes[i].IsOut(boxes[j]) && BRepExtrema_DistShapeShape(loops[i],loops[j]).Value()<1e-6) {
                    failure.other=j+1;
                    throw ProfileError{"CONTOURS_TOUCH"};
                }
            GProp_GProps props;
            BRepGProp::SurfaceProperties(disks[i],props);
            order.push_back({std::abs(props.Mass()),i});
        }
        failure.contour=0;
        std::sort(order.rbegin(),order.rend());
        std::vector<std::pair<size_t,std::vector<size_t>>> outlines;
        // Boundaries cannot touch or cross. The smallest enclosing loop is the
        // direct parent. Inside a hole, material starts again as a new face.
        std::vector<size_t> region(n,n);
        for(size_t k=0;k<n;++k) {
            const size_t i=order[k].second;
            const auto point=BRep_Tool::Pnt(TopoDS::Vertex(TopExp_Explorer(loops[i],TopAbs_VERTEX).Current()));
            size_t owner=n;
            for(size_t prev=k;prev>0;--prev) {
                const size_t j=order[prev-1].second;
                if(boxes[j].IsOut(point)) continue;
                auto state=BRepClass_FaceClassifier(disks[j],point,1e-7).State();
                if(state==TopAbs_OUT) continue;
                if(state!=TopAbs_IN) {
                    failure.contour=i+1;
                    failure.other=j+1;
                    throw ProfileError{"INVALID_HOLES"};
                }
                owner=region[j];
                // Only fuse and cut have existing stock supporting nested regions.
                if(owner==n && !nested) {
                    failure.contour=i+1;
                    failure.other=j+1;
                    throw ProfileError{"INVALID_HOLES"};
                }
                if(owner==n) {
                    // A growing inner region must not overtake its shrinking parent.
                    if(grow && BRepExtrema_DistShapeShape(loops[i],loops[j]).Value()<=2*grow+1e-6)
                        throw ProfileError{"CUT_OFFSET_FAILED"};
                    *nested=true;
                }
                break;
            }
            if(owner==n) {
                region[i]=outlines.size();
                outlines.push_back({i,{}});
            } else outlines[owner].second.push_back(i);
        }
        if(grow) {
            failure.code="CUT_OFFSET_FAILED";
            Profile expanded=*this;
            for(size_t i=0;i<n;++i) {
                failure.contour=i+1;
                // Offset each filled disk independently. Odd-depth loops are islands.
                const bool hole=region[i]==n;
                for(size_t j=0;j<i;++j) {
                    if(hole || region[j]==n || boxes[i].Distance(boxes[j])>2*grow+1e-6) continue;
                    BRepExtrema_DistShapeShape gap(loops[i],loops[j]);
                    if(!gap.IsDone() || gap.Value()<=2*grow+1e-6)
                        throw ProfileError{"CUT_OFFSET_FAILED"};
                }
                BRepOffsetAPI_MakeOffset offset(disks[i]);
                offset.Perform(hole ? -grow : grow);
                if(!offset.IsDone() || offset.Shape().IsNull()) throw ProfileError{"CUT_OFFSET_FAILED"};
                TopExp_Explorer wires(offset.Shape(),TopAbs_WIRE);
                if(!wires.More()) throw ProfileError{"CUT_OFFSET_FAILED"};
                auto& result=expanded.loops[i];
                result=TopoDS::Wire(wires.Current());
                // Planar projection of Geom_OffsetCurve can yield an invalid pcurve.
                // Fit only the trimmed offset spans so the plane can project them exactly.
                for(TopExp_Explorer edges(result,TopAbs_EDGE);edges.More();edges.Next()) {
                    auto edge=TopoDS::Edge(edges.Current());
                    if(BRepAdaptor_Curve(edge).GetType()!=GeomAbs_OffsetCurve) continue;
                    double first,last;
                    auto curve=BRep_Tool::Curve(edge,first,last);
                    GeomConvert_ApproxCurve fit(new Geom_TrimmedCurve(curve,first,last),
                                                1e-8,GeomAbs_C1,100,14);
                    if(!fit.IsDone()) throw ProfileError{"CUT_OFFSET_FAILED"};
                    BRep_Builder().UpdateEdge(edge,fit.Curve(),Precision::Confusion());
                }
                wires.Next();
                if(wires.More() || !result.Closed()) throw ProfileError{"CUT_OFFSET_FAILED"};
                auto point=BRep_Tool::Pnt(TopoDS::Vertex(TopExp_Explorer(result,TopAbs_VERTEX).Current()));
                if(BRepClass_FaceClassifier(disks[i],point,1e-7).State()!=(hole ? TopAbs_IN : TopAbs_OUT))
                    throw ProfileError{"CUT_OFFSET_FAILED"};
                BRepExtrema_DistShapeShape gap(loops[i],result);
                if(!gap.IsDone() || gap.Value()<=Precision::Confusion() || std::abs(gap.Value()-grow)>1e-6)
                    throw ProfileError{"CUT_OFFSET_FAILED"};
            }
            return expanded.face(failure,regions,nested);
        }
        TopoDS_Compound all;
        BRep_Builder builder;
        builder.MakeCompound(all);
        for(const auto& o:outlines) {
            if(regions) regions->push_back(o.first);
            failure.contour=o.first+1;
            TopoDS_Face f=disks[o.first];
            if(!o.second.empty()) {
                BRepBuilderAPI_MakeFace mk(f);
                for(size_t hole:o.second) mk.Add(loops[hole]);
                ShapeFix_Face fix(mk.Face());
                fix.FixOrientation(); // holes must run against their outline
                f=fix.Face();
                // Validate each material island with only its immediate holes.
                if(!BRepCheck_Analyzer(f).IsValid()) throw ProfileError{"INVALID_HOLES"};
            }
            if(outlines.size()==1) return f;
            builder.Add(all,f);
        }
        return all;
    }
};

double volume(const TopoDS_Shape& s) {
    GProp_GProps props;
    BRepGProp::VolumeProperties(s,props);
    return props.Mass();
}

// A cut may use several regions. Check each against the actual bodies so a
// successful cut cannot mask another one in the gap between two solids.
static bool reachesMaterial(const TopoDS_Shape& shape,const TopoDS_Shape& tool,
                            const Profile& profile,const std::vector<size_t>& regions,BuildFailure& failure) {
    std::vector<std::pair<TopoDS_Shape,Bnd_Box>> bodies;
    for(TopExp_Explorer it(shape,TopAbs_SOLID);it.More();it.Next()) {
        Bnd_Box bounds;
        BRepBndLib::Add(it.Current(),bounds);
        bodies.emplace_back(it.Current(),bounds);
    }
    size_t index=0;
    for(TopExp_Explorer it(tool,TopAbs_SOLID);it.More();it.Next(),++index) {
        Bnd_Box region;
        BRepBndLib::Add(it.Current(),region);
        bool possible=false;
        double gap=Precision::Infinite();
        gp_Pnt material,cutter;
        for(const auto& [body,bounds]:bodies) {
            if(bounds.Distance(region)>=gap) continue;
            BRepExtrema_DistShapeShape distance(body,it.Current());
            // Leave ambiguous contacts to the boolean operation and volume check.
            if(!distance.IsDone() || distance.InnerSolution() || !distance.NbSolution()) {
                possible=true;
                break;
            }
            if(distance.Value()<gap){
                gap=distance.Value();
                material=distance.PointOnShape1(1);
                cutter=distance.PointOnShape2(1);
            }
            if(gap<=Precision::Confusion()){possible=true;break;}
        }
        if(gap<Precision::Infinite() && (!possible || regions.size()==1)){
            material.Coord(failure.material[0],failure.material[1],failure.material[2]);
            cutter.Coord(failure.cutter[0],failure.cutter[1],failure.cutter[2]);
            failure.hasNearest=1;
        }
        if(!possible) {
            if(index<regions.size()) {
                // The prism traverses faces in descending area, not sketch order.
                const auto loop=regions[index];
                failure.contour=loop+1;
                failure.stroke=profile.starts.at(loop);
            }
            if(gap<Precision::Infinite()) failure.gap=gap;
            return false;
        }
    }
    return true;
}

// Subtracts a turned or lofted tool that has no flat profile to aim at the body.
bool cutSolid(TopoDS_Shape& shape,const TopoDS_Shape& tool,BuildFailure& failure) {
    failure.code="UNKNOWN";
    const double before=volume(shape);
    shape=BRepAlgoAPI_Cut(shape,tool).Shape();
    if(shape.IsNull() || !TopExp_Explorer(shape,TopAbs_SOLID).More())
        return failure.fail("INVALID_SOLID");
    // A tool that only touches the body changes the volume sum by roundoff.
    if(!(before-volume(shape)>before*1e-12)) return failure.fail("CUT_NO_EFFECT");
    return true;
}

struct FitCut {
    size_t step;
    gp_Ax2 axes;
    TopoDS_Shape stock, tool, profile;
    bool probe=false;
    gp_Ax2 sketchAxes;
};
struct StepSolid {
    size_t step;
    TopoDS_Shape tool;
};
bool applyFeatures(TopoDS_Shape& shape,const double* p,const double* end,BuildFailure& failure,
                   std::vector<FitCut>* cuts=nullptr,std::vector<StepSolid>* solids=nullptr) {
    size_t step=0;
    std::vector<TopoDS_Shape> inputs;
    std::vector<TopoDS_Shape> joints; // Edges where fused material meets the part.
    // An edge between an added face and an older one. Section edges alone would
    // miss material that sits flush on a face.
    auto remember=[&](BRepAlgoAPI_Fuse& join,const TopoDS_Shape& added) {
        TopTools_IndexedMapOfShape mine;
        for(TopExp_Explorer it(added,TopAbs_FACE);it.More();it.Next()) {
            const auto& split=join.Modified(it.Current());
            if(split.IsEmpty() && !join.IsDeleted(it.Current())) mine.Add(it.Current());
            for(NCollection_List<TopoDS_Shape>::Iterator face(split);face.More();face.Next())
                mine.Add(face.Value());
        }
        TopTools_IndexedDataMapOfShapeListOfShape faces;
        TopExp::MapShapesAndAncestors(join.Shape(),TopAbs_EDGE,TopAbs_FACE,faces);
        for(int i=1;i<=faces.Extent();i++) {
            bool fresh=false,old=false;
            for(NCollection_List<TopoDS_Shape>::Iterator face(faces(i));face.More();face.Next())
                (mine.Contains(face.Value()) ? fresh : old)=true;
            if(fresh && old) joints.push_back(faces.FindKey(i));
        }
    };
    TopoDS_Shape lastTool; // What a following ring repeats.
    bool lastCut=false;
    while(p<end) {
        // Set before invoking OCCT so exceptions preserve the failing step too.
        failure={};
        failure.step=++step;
        if(end-p<4) return false;
        const bool grown=p[0]==25.;
        const int op=grown ? 2 : int(p[0]),axis=int(p[2]),count=int(p[3]);
        const double value=p[1];
        p+=4;
        inputs.push_back(shape);
        if(op==20) continue; // suppressed cosmetic finish, preserve feature indices
        const TopoDS_Shape previous=lastTool;
        lastTool.Nullify();
        const gp_Dir dir=axis==0?gp::DX():axis==1?gp::DY():gp::DZ();
        const bool turned=op==5 || op==21; // revolve, revolve cut
        if(op<=7 || turned) {
            failure.sketch=1;
            if(grown && p==end) return failure.fail("CUT_OFFSET_FAILED");
            const double grow=grown ? *p++ : 0.;
            Profile a(p,end,failure,turned?axis:-1);
            std::vector<size_t> regions;
            bool nested=false;
            auto face=a.face(failure,op==2 ? &regions : nullptr,(op==2 || op==3) ? &nested : nullptr,grow);
            failure.contour=0;
            if(op<=4) {
                failure.code="EXTRUDE_FAILED";
                // A zero prism can overflow the OCCT stack before it throws.
                if(value==0.) return false;
                auto tool=BRepPrimAPI_MakePrism(face,gp_Vec(a.axes.Direction())*value).Shape();
                if(tool.IsNull()) return false;
                failure.code="UNKNOWN";
                if(op==1) { shape=tool; if(solids && step<=32) solids->push_back({step,tool}); }
                if(op==2) {
                    // A probe replays through the cut frame and final placement without cutting.
                    if(cuts && cuts->size()==1 && cuts->front().probe && cuts->front().step==step) {
                        cuts->front()={step,a.axes,shape,tool,face,true,a.axes};
                        continue;
                    }
                    if(!reachesMaterial(shape,tool,a,regions,failure)) return failure.fail("CUT_NO_EFFECT");
                    if(nested) {
                        // A touching inner tool can be masked by a successful outer cut.
                        size_t index=0;
                        for(TopExp_Explorer it(tool,TopAbs_SOLID);it.More();it.Next(),++index) {
                            auto common=BRepAlgoAPI_Common(shape,it.Current()).Shape();
                            if(common.IsNull() || !(volume(common)>0.)) {
                                failure.contour=regions.at(index)+1;
                                failure.stroke=a.starts.at(regions[index]);
                                return failure.fail("CUT_NO_EFFECT");
                            }
                        }
                    }
                    if(cuts) for(auto& cut:*cuts) if(cut.step==step)
                        cut={step,a.axes,shape,tool,face};
                    const TopoDS_Shape stock=shape;
                    const double before=volume(stock);
                    shape=BRepAlgoAPI_Cut(shape,tool).Shape();
                    lastTool=tool; lastCut=true;
                    if(shape.IsNull()) return failure.fail("INVALID_SOLID");
                    const double removed=before-volume(shape);
                    if(removed<=0.) return failure.fail("CUT_NO_EFFECT");
                    // A tangent tool can split a face and change the volume sum by roundoff.
                    // Confirm actual material in that case, preserving genuine small cuts.
                    if(removed<=before*1e-12) {
                        BRepAlgoAPI_Common overlap(stock,tool);
                        if(!overlap.IsDone()) return failure.fail("INVALID_SOLID");
                        if(!TopExp_Explorer(overlap.Shape(),TopAbs_SOLID).More())
                            return failure.fail("CUT_NO_EFFECT");
                    }
                    if(nested) {
                        TopExp_Explorer solids(shape,TopAbs_SOLID);
                        if(!solids.More()) return failure.fail("INVALID_SOLID");
                        solids.Next();
                        if(solids.More()) return failure.fail("INVALID_SOLID");
                    }
                }
                if(op==3) { BRepAlgoAPI_Fuse join(shape,tool); shape=join.Shape(); remember(join,tool); lastTool=tool; lastCut=false; if(solids && step<=32) solids->push_back({step,tool}); }
                if(op==4) shape=BRepAlgoAPI_Common(shape,tool).Shape();
            } else if(turned) {
                gp_Ax1 ax(a.axes.Location(),axis==0?a.axes.XDirection():a.axes.YDirection());
                auto tool=BRepPrimAPI_MakeRevol(face,ax,value*3.141592653589793/180.).Shape();
                if(op==5) {
                    shape=tool;
                    if(solids && step<=32) solids->push_back({step,shape});
                } else {
                    if(!cutSolid(shape,tool,failure)) return false;
                    lastTool=tool; lastCut=true;
                }
            } else {
                failure.sketch=2;
                Profile b(p,end,failure);
                if(op==6) {
                    if(!b.wire.Closed()) { failure.gap=endpointGap(b.wire); return failure.fail("OPEN_PROFILE"); }
                    b.face(failure);
                    failure.contour=0;
                    if(a.loops.size()!=1 || b.loops.size()!=1) {
                        failure.sketch=a.loops.size()!=1 ? 1 : 2;
                        return false;
                    }
                    failure.sketch=0;
                    BRepOffsetAPI_ThruSections loft(true);
                    loft.AddWire(a.wire);loft.AddWire(b.wire);
                    loft.Build();if(!loft.IsDone()) return false;
                    shape=loft.Shape();
                    if(solids && step<=32) solids->push_back({step,shape});
                } else {
                    if(b.loops.size()!=1) return false;
                    failure.sketch=0;
                    shape=BRepOffsetAPI_MakePipe(b.wire,face).Shape();
                    if(solids && step<=32) solids->push_back({step,shape});
                }
            }
        } else if(op==15 || op==22) { // curved rod, curved cut
            if(count<3 || count>16 || end-p<4*count) return false;
            auto point=[&](int i){return gp_Pnt(p[4*i],p[4*i+1],p[4*i+2]);};
            BRepOffsetAPI_ThruSections loft(true,false);
            // Transport the seam along the tangent bisectors to avoid twisting sections.
            loft.CheckCompatibility(false);
            gp_Dir seam;
            for(int i=0;i<count;i++) {
                gp_Vec tangent;
                if(i>0) tangent+=gp_Vec(point(i-1),point(i)).Normalized();
                if(i+1<count) tangent+=gp_Vec(point(i),point(i+1)).Normalized();
                if(tangent.SquareMagnitude()<1e-12) return false;
                gp_Ax2 plane(point(i),gp_Dir(tangent));
                if(i && !seam.IsParallel(plane.Direction(),1e-8)) plane.SetXDirection(seam);
                seam=plane.XDirection();
                auto edge=BRepBuilderAPI_MakeEdge(gp_Circ(plane,p[4*i+3])).Edge();
                loft.AddWire(BRepBuilderAPI_MakeWire(edge).Wire());
            }
            p+=4*count;
            loft.Build();
            if(!loft.IsDone() || loft.Shape().ShapeType()!=TopAbs_SOLID) return false;
            const auto rod=loft.Shape();
            lastTool=rod; lastCut=op==22;
            if(op==22) {
                if(!cutSolid(shape,rod,failure)) return false;
            } else {
                if(shape.IsNull()) shape=rod;
                else {
                    BRepAlgoAPI_Fuse join(shape,rod);
                    if(!join.IsDone() || join.Shape().IsNull()) return failure.fail("INVALID_SOLID");
                    TopExp_Explorer bodies(join.Shape(),TopAbs_SOLID);
                    if(!bodies.More()) return failure.fail("INVALID_SOLID");
                    bodies.Next();
                    if(bodies.More()) return failure.fail("DISCONNECTED_ROD");
                    shape=join.Shape();
                    remember(join,rod);
                }
                if(solids && step<=32) solids->push_back({step,rod});
            }
        } else if(op==8 || op==9 || op==13 || (op>=16 && op<=19)) {
            const bool bevel=op==9 || op==17 || op==19;
            const bool selected=op>=16;
            std::vector<int> groups;
            if(op>=18) {
                if(count<2 || count>18 || end-p<count) return failure.fail("INVALID_EDGE_SELECTION");
                for(int k=0;k<count;k++) groups.push_back(int(*p++));
            } else if(selected) groups.push_back(count);
            unsigned matched=0;
            auto bounds=[](const TopoDS_Shape& s,double* b) {
                Bnd_Box box;
                BRepBndLib::AddOptimal(s,box,false,false);
                box.Get(b[0],b[1],b[2],b[3],b[4],b[5]);
            };
            double part[6];
            TopTools_IndexedMapOfShape original;
            if(selected && axis<0) {
                if(size_t(-axis)>=step) return failure.fail("INVALID_EDGE_SELECTION");
                const auto& base=inputs[-axis-1];
                bounds(base,part);
                TopExp::MapShapes(base,TopAbs_EDGE,original);
            } else if(selected) bounds(shape,part);
            std::vector<TopoDS_Edge> targets;
            TopTools_IndexedDataMapOfShapeListOfShape edges;
            bool hasSeams=false;
            TopExp::MapShapesAndAncestors(shape,TopAbs_EDGE,TopAbs_FACE,edges);
            for(int j=1;j<=edges.Extent();j++) {
                const auto& e=TopoDS::Edge(edges.FindKey(j));
                if(BRep_Tool::Degenerated(e)) continue;
                // A fuse can split a plane. Its internal seams have no corner to finish.
                const auto& faces=edges(j);
                if(faces.Extent()==2) {
                    BRepAdaptor_Surface a(TopoDS::Face(faces.First())), b(TopoDS::Face(faces.Last()));
                    if(a.GetType()==GeomAbs_Plane && b.GetType()==GeomAbs_Plane &&
                       a.Plane().Axis().IsParallel(b.Plane().Axis(),Precision::Angular())) {
                        hasSeams=true;
                        continue;
                    }
                }
                if(op==13) {
                    BRepAdaptor_Curve curve(e);
                    if(curve.GetType()!=GeomAbs_Line ||
                       !curve.Line().Direction().IsParallel(gp::DZ(),1e-8)) continue;
                }
                if(selected) {
                    double edge[6];
                    bounds(e,edge);
                    int planes=0;
                    for(int k=0;k<6;k++) {
                        // The whole edge must lie on every requested plane.
                        if(std::abs(edge[(k+3)%6]-part[k])<=1e-6) planes|=1<<k;
                    }
                    // Bit 6 is the "joint" selection, not a bounding plane.
                    for(const auto& joint:joints) if(joint.IsSame(e)) planes|=64;
                    unsigned hits=0;
                    for(size_t k=0;k<groups.size();k++)
                        if((planes & groups[k])==groups[k]) hits|=1u<<k;
                    if(!hits) continue;
                    // Two planes identify a line. Only accept surviving spans
                    // of an actual original edge, never a new rib on that line.
                    if(axis<0) {
                        bool survives=false;
                        for(int k=1;k<=original.Extent() && !survives;k++) {
                            const auto& old=TopoDS::Edge(original(k));
                            if(BRep_Tool::Degenerated(old) || BRepAdaptor_Curve(old).GetType()!=GeomAbs_Line) continue;
                            double prior[6];
                            bounds(old,prior);
                            survives=true;
                            for(int d=0;d<3;d++)
                                if(edge[d]<prior[d]-1e-6 || edge[d+3]>prior[d+3]+1e-6 ||
                                   (edge[d+3]-edge[d]<1e-6 && prior[d+3]-prior[d]>1e-6)) survives=false;
                        }
                        if(!survives) continue;
                    }
                    matched|=hits;
                }
                targets.push_back(e);
            }
            for(size_t k=0;k<groups.size();k++) {
                if(!(matched & (1u<<k))) {
                    failure.other=k+1;
                    return failure.fail("NO_MATCHING_EDGE");
                }
            }
            if(targets.empty()) return failure.fail("NO_MATCHING_EDGE");
            failure.code=bevel?"CHAMFER_FAILED":"FILLET_FAILED";
            TopoDS_Shape stock=shape;
            auto attempt=[&](double size)->TopoDS_Shape {
                try {
                    TopoDS_Shape result;
                    if(bevel) {
                        BRepFilletAPI_MakeChamfer chamfer(stock);
                        for(const auto& e:targets) chamfer.Add(size,e);
                        result=chamfer.Shape();
                    } else {
                        BRepFilletAPI_MakeFillet fillet(stock);
                        for(const auto& e:targets) fillet.Add(size,e);
                        result=fillet.Shape();
                    }
                    if(!result.IsNull() && TopExp_Explorer(result,TopAbs_SOLID).More()
                       && BRepCheck_Analyzer(result).IsValid()) return result;
                } catch(const Standard_Failure&) {}
                return {};
            };
            auto finished=attempt(value);
            if(finished.IsNull() && hasSeams) {
                // Even an unselected split can obstruct the contour. Merge faces only,
                // keeping the original selection and never extending a selected span.
                ShapeUpgrade_UnifySameDomain merge(shape,false,true);
                merge.Build();
                TopTools_IndexedMapOfShape remaining;
                TopExp::MapShapes(merge.Shape(),TopAbs_EDGE,remaining);
                auto mapped=targets;
                bool complete=true;
                for(auto& e:mapped) {
                    const auto& changed=merge.History()->Modified(e);
                    if(changed.Extent()==1) e=TopoDS::Edge(changed.First());
                    if(!remaining.Contains(e)) { complete=false; break; }
                }
                if(complete) {
                    stock=merge.Shape();
                    targets.swap(mapped);
                    finished=attempt(value);
                }
            }
            if(finished.IsNull()){
                // Only suggest a tested lower bound. Never silently shrink the requested finish.
                double lo=0,hi=value;
                for(int k=0;k<10 && hi-lo>0.001;k++){
                    double mid=(lo+hi)/2;
                    if(attempt(mid).IsNull()) hi=mid;
                    else lo=mid;
                }
                failure.gap=lo;
                return false;
            }
            shape=finished;
            continue;
        } else if(op==10) {
            TopoDS_Shape lid;
            double best=-1e100;
            for(TopExp_Explorer it(shape,TopAbs_FACE);it.More();it.Next()) {
                BRepAdaptor_Surface surf(TopoDS::Face(it.Current()));
                if(surf.GetType()!=GeomAbs_Plane || !surf.Plane().Axis().Direction().IsParallel(dir,1e-7)) continue;
                double h=surf.Plane().Location().XYZ().Dot(dir.XYZ());
                if(h>best){best=h;lid=it.Current();}
            }
            if(lid.IsNull()) return false;
            NCollection_List<TopoDS_Shape> lids;
            lids.Append(lid);
            BRepOffsetAPI_MakeThickSolid shell;
            shell.MakeThickSolidByJoin(shape,lids,-value,1e-5);
            shape=shell.Shape();
        } else if(op==11) {
            TopoDS_Compound copies;
            BRep_Builder builder;
            builder.MakeCompound(copies);
            const size_t own=joints.size();
            for(int i=0;i<count;i++) {
                gp_Trsf tr;tr.SetTranslation(gp_Vec(dir)*(i*value));
                const TopLoc_Location at(tr); // One datum, or the moved edges compare unequal.
                builder.Add(copies,shape.Moved(at));
                for(size_t k=0;k<own;k++) joints.push_back(joints[k].Moved(at));
            }
            if(solids) solids->clear();
            shape=copies;
        } else if(op==12) {
            gp_Trsf tr;tr.SetMirror(gp_Ax2(gp::Origin(),dir));
            if(cuts) cuts->clear(); // A reflected profile needs a new handedness.
            if(solids) solids->clear();
            shape=BRepBuilderAPI_Transform(shape,tr,true).Shape();
        } else if(op==23) { // ring: repeat the previous cut or join around an axis
            if(previous.IsNull() || count<2) return failure.fail("INVALID_OPERATION");
            for(int i=1;i<count;i++) {
                gp_Trsf turn;
                turn.SetRotation(gp_Ax1(gp::Origin(),dir),i*value*3.141592653589793/180.);
                const auto copy=previous.Moved(TopLoc_Location(turn));
                if(lastCut) {
                    if(!cutSolid(shape,copy,failure)) return false;
                } else {
                    BRepAlgoAPI_Fuse join(shape,copy);
                    if(!join.IsDone() || join.Shape().IsNull()) return failure.fail("INVALID_SOLID");
                    shape=join.Shape();
                    remember(join,copy);
                }
            }
        } else if(op==24) { // symmetry: keep the part and join its mirror image
            gp_Trsf tr;tr.SetMirror(gp_Ax2(gp::Origin(),dir));
            BRepBuilderAPI_Transform flip(shape,tr,true);
            TopTools_IndexedMapOfShape present;
            TopExp::MapShapes(shape,TopAbs_EDGE,present);
            for(size_t k=0,own=joints.size();k<own;k++)
                if(present.Contains(joints[k])) joints.push_back(flip.ModifiedShape(joints[k]));
            BRepAlgoAPI_Fuse join(shape,flip.Shape());
            if(!join.IsDone() || join.Shape().IsNull()) return failure.fail("INVALID_SOLID");
            // Merge the faces split on the mirror plane so no seam is left to fillet.
            ShapeUpgrade_UnifySameDomain merge(join.Shape());
            merge.Build();
            if(cuts) cuts->clear();
            if(solids) solids->clear();
            shape=merge.Shape();
        } else if(op==14 && end-p==7) {
            gp_Trsf tr;
            tr.SetRotation(gp_Quaternion(p[3],p[4],p[5],p[6]));
            tr.SetTranslationPart(gp_Vec(p[0],p[1],p[2]));
            if(cuts) for(auto& cut:*cuts) if(!cut.stock.IsNull()){
                cut.axes.Transform(tr);
                for(auto s:{&cut.stock,&cut.tool,&cut.profile}) s->Move(TopLoc_Location(tr));
            }
            if(solids) for(auto& s:*solids) s.tool.Move(TopLoc_Location(tr));
            shape=BRepBuilderAPI_Transform(shape,tr,true).Shape();
            p+=7;
        } else return false;
        if(shape.IsNull() || !TopExp_Explorer(shape,TopAbs_SOLID).More() || !BRepCheck_Analyzer(shape).IsValid())
            return failure.fail("INVALID_SOLID");
    }
    failure={};
    return true;
}
}
