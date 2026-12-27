#pragma once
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
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepOffsetAPI_MakePipe.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRep_Builder.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopExp.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>
#include <cmath>
#include <BRep_Tool.hxx>

namespace {
// Same local basis as web/src/lib/cad/sketch.ts.
struct Profile {
    gp_Ax2 axes;
    TopoDS_Wire wire;
    Profile(const double*& p,const double* end) {
        if (end-p<7) throw std::invalid_argument("plane");
        gp_Dir n(p[3],p[4],p[5]);
        axes=gp_Ax2(gp_Pnt(p[0],p[1],p[2]),n,std::hypot(p[3],p[4])<1e-8 ? gp::DX() : gp_Dir(-p[4],p[3],0));
        int count=int(p[6]);
        p+=7;
        if (count<1 || end-p<count*8) throw std::invalid_argument("profile");
        auto pt=[&](double x,double y) {
            return axes.Location().Translated(gp_Vec(axes.XDirection())*x+gp_Vec(axes.YDirection())*y);
        };
        BRepBuilderAPI_MakeWire w;
        auto add=[&](const TopoDS_Edge& e) {
            w.Add(e);
            if(!w.IsDone()) throw std::invalid_argument("disconnected");
        };
        auto line=[&](gp_Pnt a,gp_Pnt b){add(BRepBuilderAPI_MakeEdge(a,b).Edge());};
        auto arc=[&](gp_Pnt a,gp_Pnt m,gp_Pnt b) {
            add(BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(a,m,b).Value()).Edge());
        };
        for(int k=0;k<count;k++,p+=8) {
            const auto a=pt(p[1],p[2]), b=pt(p[3],p[4]);
            const double dx=p[3]-p[1], dy=p[4]-p[2], r=std::hypot(dx,dy);
            auto polar=[&](double t){return pt(p[1]+dx*cos(t)-dy*sin(t),p[2]+dy*cos(t)+dx*sin(t));};
            int kind=int(p[0]);
            if(kind==1 && std::abs(p[7])>=2*3.141592653589793-1e-10) kind=2;
            switch(kind) {
                case 0: line(a,b); break;
                case 1: arc(b,polar(p[7]/2),polar(p[7]));break;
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
        wire=w.Wire();
    }
    TopoDS_Face face() const {
        if(!wire.Closed()) throw std::invalid_argument("open");
        auto f=BRepBuilderAPI_MakeFace(gp_Pln(axes),wire,true).Face();
        if(!BRepCheck_Analyzer(f).IsValid()) throw std::invalid_argument("face");
        return f;
    }
};

double volume(const TopoDS_Shape& s) {
    GProp_GProps props;
    BRepGProp::VolumeProperties(s,props);
    return props.Mass();
}

bool applyFeatures(TopoDS_Shape& shape,const double* p,const double* end) {
    while(p<end) {
        if(end-p<4) return false;
        const int op=int(p[0]),axis=int(p[2]),count=int(p[3]);
        const double value=p[1];
        p+=4;
        const gp_Dir dir=axis==0?gp::DX():axis==1?gp::DY():gp::DZ();
        if(op<=7) {
            Profile a(p,end);
            auto face=a.face();
            if(op<=4) {
                auto tool=BRepPrimAPI_MakePrism(face,gp_Vec(a.axes.Direction())*value).Shape();
                if(op==1) shape=tool;
                if(op==2) {
                    const double before=volume(shape);
                    shape=BRepAlgoAPI_Cut(shape,tool).Shape();
                    if(shape.IsNull() || volume(shape)>=before) return false;
                }
                if(op==3) shape=BRepAlgoAPI_Fuse(shape,tool).Shape();
                if(op==4) shape=BRepAlgoAPI_Common(shape,tool).Shape();
            } else if(op==5) {
                gp_Ax1 ax(a.axes.Location(),axis==0?a.axes.XDirection():a.axes.YDirection());
                shape=BRepPrimAPI_MakeRevol(face,ax,value*3.141592653589793/180.).Shape();
            } else {
                Profile b(p,end);
                if(op==6) {
                    if(!b.wire.Closed()) return false;
                    BRepOffsetAPI_ThruSections loft(true);
                    loft.AddWire(a.wire);loft.AddWire(b.wire);
                    loft.Build();if(!loft.IsDone()) return false;
                    shape=loft.Shape();
                } else shape=BRepOffsetAPI_MakePipe(b.wire,face).Shape();
            }
        } else if(op==8 || op==9 || op==13) {
            TopTools_IndexedMapOfShape edges;
            TopExp::MapShapes(shape,TopAbs_EDGE,edges);
            BRepFilletAPI_MakeFillet fillet(shape);
            BRepFilletAPI_MakeChamfer chamfer(shape);
            for(int j=1;j<=edges.Extent();j++) {
                const auto& e=TopoDS::Edge(edges(j));
                if(BRep_Tool::Degenerated(e)) continue;
                if(op==13) {
                    BRepAdaptor_Curve curve(e);
                    if(curve.GetType()!=GeomAbs_Line ||
                       !curve.Line().Direction().IsParallel(gp::DZ(),1e-8)) continue;
                }
                if(op!=9) fillet.Add(value,e);
                else chamfer.Add(value,e);
            }
            shape=op!=9?fillet.Shape():chamfer.Shape();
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
            for(int i=0;i<count;i++) {
                gp_Trsf tr;tr.SetTranslation(gp_Vec(dir)*(i*value));
                builder.Add(copies,shape.Moved(TopLoc_Location(tr)));
            }
            shape=copies;
        } else if(op==12) {
            gp_Trsf tr;tr.SetMirror(gp_Ax2(gp::Origin(),dir));
            shape=BRepBuilderAPI_Transform(shape,tr,true).Shape();
        } else if(op==14 && end-p==7) {
            gp_Trsf tr;
            tr.SetRotation(gp_Quaternion(p[3],p[4],p[5],p[6]));
            tr.SetTranslationPart(gp_Vec(p[0],p[1],p[2]));
            shape=BRepBuilderAPI_Transform(shape,tr,true).Shape();
            p+=7;
        } else return false;
        if(shape.IsNull() || !TopExp_Explorer(shape,TopAbs_SOLID).More() || !BRepCheck_Analyzer(shape).IsValid()) return false;
    }
    return true;
}
}
